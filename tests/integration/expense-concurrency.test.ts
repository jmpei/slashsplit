// Concurrent writes to one expense through the real route handlers and Postgres. To force an
// interleaving, a helper holds the household row FOR UPDATE: every writer stalls at
// bumpHouseholdVersion until it is released, and the steps follow lock waits seen in
// pg_stat_activity, not sleeps. Integration files run one at a time, so the waits counted are ours.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@/server/db";
import { auth } from "@/server/auth";
import { POST as createHousehold } from "@/app/api/v1/households/route";
import { POST as joinHousehold } from "@/app/api/v1/households/join/route";
import { GET as getBalances } from "@/app/api/v1/households/[id]/balances/route";
import { POST as createExpense } from "@/app/api/v1/households/[id]/expenses/route";
import {
  DELETE as deleteExpense,
  PATCH as patchExpense,
} from "@/app/api/v1/households/[id]/expenses/[eid]/route";
import { POST as confirmDraft } from "@/app/api/v1/households/[id]/expenses/[eid]/confirm/route";
import { POST as scanReceipt } from "@/app/api/v1/households/[id]/receipts/scan/route";

const runId = Date.now();
const domain = `-race-${runId}@test.slashsplit.dev`;
const createdHouseholdIds: string[] = [];

type Caller = { userId: string; cookie: string };

async function signUp(name: string): Promise<Caller> {
  const { headers, response } = await auth.api.signUpEmail({
    returnHeaders: true,
    body: { name, email: `${name.toLowerCase()}${domain}`, password: "correct-horse-battery" },
  });
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { userId: response.user.id, cookie };
}

function request(path: string, caller: Caller, method = "GET", body?: unknown): Request {
  return new Request(`http://localhost:3100${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: caller.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const householdParams = (id: string) => ({ params: Promise.resolve({ id }) });
const expenseParams = (id: string, eid: string) => ({ params: Promise.resolve({ id, eid }) });

// The status the client would see: a handler that throws becomes a 500 in Next.js.
async function statusOf(response: Promise<Response>): Promise<number> {
  try {
    return (await response).status;
  } catch {
    return 500;
  }
}

type HeldLock = { release: () => Promise<void> };
// The lock a test still holds; afterEach releases it, so a failed assertion cannot keep it.
let heldLock: HeldLock | null = null;

// Holds the household row FOR UPDATE in its own transaction until release() is called.
async function holdHouseholdLock(householdId: string): Promise<HeldLock> {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let locked!: () => void;
  const held = new Promise<void>((resolve) => (locked = resolve));
  const transaction = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Household" WHERE id = ${householdId} FOR UPDATE`;
      locked();
      await gate;
    },
    { timeout: 15000 },
  );
  await Promise.race([held, transaction]);
  heldLock = {
    release: async () => {
      heldLock = null;
      open();
      await transaction;
    },
  };
  return heldLock;
}

// Resolves once n backends in this database are waiting on a lock.
async function waitForLockWaiters(n: number): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row.waiting >= n) return;
    if (Date.now() > deadline) throw new Error(`Expected ${n} lock waiters, saw ${row.waiting}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let ada: Caller;
let bo: Caller;
let cy: Caller;
let houseId: string;

const base = () => ({ payerId: ada.userId, merchant: "Rent", date: "2026-12-01", totalCents: 90000 });

async function newEqualExpense(): Promise<string> {
  const res = await createExpense(
    request(`/api/v1/households/${houseId}/expenses`, ada, "POST", { ...base(), splitMode: "EQUAL" }),
    householdParams(houseId),
  );
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

function patchAllToOne(eid: string, caller: Caller): Promise<Response> {
  return patchExpense(
    request(`/api/v1/households/${houseId}/expenses/${eid}`, caller, "PATCH", {
      ...base(),
      splitMode: "RATIO",
      weights: [{ userId: caller.userId, weight: 1 }],
    }),
    expenseParams(houseId, eid),
  );
}

async function storedShares(eid: string) {
  const rows = await prisma.expenseShare.findMany({ where: { expenseId: eid } });
  return rows.map((s) => ({ userId: s.userId, amountCents: s.amountCents }));
}

beforeAll(async () => {
  [ada, bo, cy] = await Promise.all([signUp("Ada"), signUp("Bo"), signUp("Cy")]);
  const res = await createHousehold(request("/api/v1/households", ada, "POST", { name: "Race House" }));
  const house = await res.json();
  houseId = house.id;
  createdHouseholdIds.push(houseId);
  for (const member of [bo, cy]) {
    await joinHousehold(request("/api/v1/households/join", member, "POST", { inviteCode: house.inviteCode }));
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await heldLock?.release();
});

afterAll(async () => {
  await prisma.household.deleteMany({ where: { id: { in: createdHouseholdIds } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: domain } } });
  await prisma.$disconnect();
});

describe("concurrent writes to one expense", () => {
  test("two concurrent PATCHes leave one set of shares that adds up to the total", async () => {
    const eid = await newEqualExpense();
    const lock = await holdHouseholdLock(houseId);
    const boPatch = statusOf(patchAllToOne(eid, bo));
    await waitForLockWaiters(1);
    const cyPatch = statusOf(patchAllToOne(eid, cy));
    await waitForLockWaiters(2);
    await lock.release();

    expect([await boPatch, await cyPatch]).toEqual([200, 200]);
    // Cy committed last, so Cy's edit wins in full.
    expect(await storedShares(eid)).toEqual([{ userId: cy.userId, amountCents: 90000 }]);
    expect(await prisma.expenseWeight.count({ where: { expenseId: eid } })).toBe(1);
    const balances = await statusOf(
      getBalances(request(`/api/v1/households/${houseId}/balances`, ada), householdParams(houseId)),
    );
    expect(balances).toBe(200);
  });

  test("a PATCH that loses to a DELETE gets 404", async () => {
    const eid = await newEqualExpense();
    const lock = await holdHouseholdLock(houseId);
    const deleted = statusOf(
      deleteExpense(
        request(`/api/v1/households/${houseId}/expenses/${eid}`, ada, "DELETE"),
        expenseParams(houseId, eid),
      ),
    );
    await waitForLockWaiters(1);
    const patched = statusOf(patchAllToOne(eid, bo));
    await waitForLockWaiters(2);
    await lock.release();

    expect([await deleted, await patched]).toEqual([204, 404]);
    expect(await storedShares(eid)).toEqual([]);
  });

  test("a DELETE that loses to a PATCH gets 204", async () => {
    const eid = await newEqualExpense();
    const lock = await holdHouseholdLock(houseId);
    const patched = statusOf(patchAllToOne(eid, bo));
    await waitForLockWaiters(1);
    const deleted = statusOf(
      deleteExpense(
        request(`/api/v1/households/${houseId}/expenses/${eid}`, ada, "DELETE"),
        expenseParams(houseId, eid),
      ),
    );
    await waitForLockWaiters(2);
    await lock.release();

    expect([await patched, await deleted]).toEqual([200, 204]);
    expect(await storedShares(eid)).toEqual([]);
    expect(await prisma.expense.findUnique({ where: { id: eid } })).toBeNull();
  });

  test("twenty unsynchronised PATCH pairs never corrupt shares", async () => {
    const statuses: number[] = [];
    const sums: number[] = [];
    for (let i = 0; i < 20; i++) {
      const eid = await newEqualExpense();
      statuses.push(...(await Promise.all([statusOf(patchAllToOne(eid, bo)), statusOf(patchAllToOne(eid, cy))])));
      sums.push((await storedShares(eid)).reduce((acc, s) => acc + s.amountCents, 0));
    }
    expect(statuses).toEqual(Array(40).fill(200));
    expect(sums).toEqual(Array(20).fill(90000));
  }, 60000);

  test("a PATCH during a draft's confirm gets 409", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    const scan = await scanReceipt(
      request(`/api/v1/households/${houseId}/receipts/scan`, ada, "POST", {
        mimeType: "image/jpeg",
        dataBase64: "/9j/4AAQ",
      }),
      householdParams(houseId),
    );
    expect(scan.status).toBe(201);
    const eid = (await scan.json()).id;

    const lock = await holdHouseholdLock(houseId);
    const confirming = confirmDraft(
      request(`/api/v1/households/${houseId}/expenses/${eid}/confirm`, ada, "POST"),
      expenseParams(houseId, eid),
    );
    await waitForLockWaiters(1);
    const patched = await statusOf(patchAllToOne(eid, bo));
    await lock.release();

    expect(patched).toBe(409);
    const confirmed = await confirming;
    expect(confirmed.status).toBe(200);
    const shares = (await confirmed.json()).shares as { amountCents: number }[];
    expect(shares.reduce((acc, s) => acc + s.amountCents, 0)).toBe(1123);
    expect((await storedShares(eid)).reduce((acc, s) => acc + s.amountCents, 0)).toBe(1123);
  });
});
