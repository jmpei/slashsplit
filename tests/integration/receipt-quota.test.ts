// Daily receipt-scan quota through the real scan route and Postgres. Each scan is a paid Gemini call,
// so a user gets RECEIPT_SCAN_DAILY_LIMIT scans per UTC day. The extractor is the fixture one.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@/server/db";
import { auth } from "@/server/auth";
import { POST as createHousehold } from "@/app/api/v1/households/route";
import { POST as joinHousehold } from "@/app/api/v1/households/join/route";
import { POST as scanReceipt } from "@/app/api/v1/households/[id]/receipts/scan/route";
import { consumeScanQuota } from "@/server/receipt-quota";

const runId = Date.now();
const domain = `-quota-${runId}@test.slashsplit.dev`;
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

function jsonRequest(path: string, caller: Caller, body: unknown): Request {
  return new Request(`http://localhost:3100${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: caller.cookie },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const smallJpeg = { mimeType: "image/jpeg", dataBase64: "/9j/4AAQ" };
const notAnImage = { mimeType: "image/jpeg", dataBase64: Buffer.from("hello").toString("base64") };

function scan(caller: Caller, body: unknown = smallJpeg) {
  return scanReceipt(jsonRequest(`/api/v1/households/${houseId}/receipts/scan`, caller, body), params(houseId));
}

const draftCount = (payerId: string) =>
  prisma.expense.count({ where: { householdId: houseId, payerId, status: "DRAFT" } });

let ada: Caller;
let bo: Caller;
let cy: Caller;
let houseId: string;
let inviteCode: string;

beforeAll(async () => {
  [ada, bo, cy] = await Promise.all([signUp("Ada"), signUp("Bo"), signUp("Cy")]);
  const res = await createHousehold(jsonRequest("/api/v1/households", ada, { name: "Quota House" }));
  const house = await res.json();
  houseId = house.id;
  inviteCode = house.inviteCode;
  createdHouseholdIds.push(houseId);
  await joinHousehold(jsonRequest("/api/v1/households/join", bo, { inviteCode: house.inviteCode }));
  await joinHousehold(jsonRequest("/api/v1/households/join", cy, { inviteCode: house.inviteCode }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await prisma.household.deleteMany({ where: { id: { in: createdHouseholdIds } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: domain } } });
  await prisma.$disconnect();
});

describe("daily receipt-scan quota on the scan route", () => {
  test("the scan past the daily limit is refused with 429 and Retry-After, and saves no draft", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    vi.stubEnv("RECEIPT_SCAN_DAILY_LIMIT", "2");
    expect((await scan(ada)).status).toBe(201);
    expect((await scan(ada)).status).toBe(201);

    const refused = await scan(ada);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/limit of 2 receipt scans/);
    const retryAfter = Number(refused.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(86400);
    expect(await draftCount(ada.userId)).toBe(2);
  });

  test("the limit is per user: another member can still scan", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    vi.stubEnv("RECEIPT_SCAN_DAILY_LIMIT", "2");
    expect((await scan(bo)).status).toBe(201);
  });

  test("a rejected upload (not an image) does not use up a scan", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    vi.stubEnv("RECEIPT_SCAN_DAILY_LIMIT", "1");
    expect((await scan(cy, notAnImage)).status).toBe(400);
    expect((await scan(cy)).status).toBe(201);
    expect((await scan(cy)).status).toBe(429);
  });
});

describe("the 429 message", () => {
  test("a limit of 1 says '1 receipt scan', not 'scans'", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    vi.stubEnv("RECEIPT_SCAN_DAILY_LIMIT", "1");
    const gus = await signUp("Gus");
    await joinHousehold(jsonRequest("/api/v1/households/join", gus, { inviteCode }));
    expect((await scan(gus)).status).toBe(201);
    const refused = await scan(gus);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/limit of 1 receipt scan\./);
  });

  test("a limit of 0 says scanning is turned off and sends no Retry-After", async () => {
    vi.stubEnv("RECEIPT_EXTRACTOR", "fixture:costco");
    vi.stubEnv("RECEIPT_SCAN_DAILY_LIMIT", "0");
    const refused = await scan(ada);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/turned off/);
    expect(refused.headers.get("retry-after")).toBeNull();
  });
});

describe("consumeScanQuota", () => {
  test("a new UTC day starts a fresh count", async () => {
    const user = await signUp("Dee");
    const day1 = new Date("2026-12-05T12:00:00Z");
    const day2 = new Date("2026-12-06T00:00:01Z");
    expect(await consumeScanQuota(user.userId, 1, day1)).toBe(true);
    expect(await consumeScanQuota(user.userId, 1, day1)).toBe(false);
    expect(await consumeScanQuota(user.userId, 1, day2)).toBe(true);
  });

  test("10 concurrent scans against a limit of 3 let exactly 3 through", async () => {
    const user = await signUp("Eli");
    const now = new Date("2026-12-05T12:00:00Z");
    const results = await Promise.all(
      Array.from({ length: 10 }, () => consumeScanQuota(user.userId, 3, now)),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  test("a limit of 0 refuses every scan", async () => {
    const user = await signUp("Fay");
    expect(await consumeScanQuota(user.userId, 0)).toBe(false);
  });
});
