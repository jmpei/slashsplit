// The API tokens page's server actions (#13) against real Postgres: like the /api/v1/tokens routes,
// they check the Session row, so a cookie kept after sign-out redirects to sign-in.
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@/server/db";
import { auth } from "@/server/auth";
import { createTokenAction, revokeTokenAction } from "@/app/settings/tokens/actions";
import { GET as listHouseholds } from "@/app/api/v1/households/route";

let requestCookie = "";

// vi.mock is hoisted above the imports. Our code reads the request through this mocked
// next/headers. Better Auth's nextCookies plugin is an external dependency, so it loads the real
// module, whose headers() and cookies() throw outside a request scope; the plugin swallows that.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: requestCookie }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const runId = Date.now();
const domain = `-token-actions-${runId}@test.slashsplit.dev`;

async function signUp(name: string): Promise<{ userId: string; cookie: string }> {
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

async function signOut(user: { userId: string; cookie: string }) {
  await auth.api.signOut({ headers: new Headers({ cookie: user.cookie }) });
  expect(await prisma.session.count({ where: { userId: user.userId } })).toBe(0);
}

function form(name: string): FormData {
  const data = new FormData();
  data.set("name", name);
  return data;
}

const bearerList = (token: string) =>
  listHouseholds(new Request("http://localhost:3100/api/v1/households", { headers: { authorization: `Bearer ${token}` } }));

beforeEach(() => {
  requestCookie = "";
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { endsWith: domain } } });
  await prisma.$disconnect();
});

describe("token server actions", () => {
  test("createTokenAction with a live cookie returns the plaintext token", async () => {
    const user = await signUp("Fay");
    requestCookie = user.cookie;
    const state = await createTokenAction({ error: "" }, form("Live session"));
    expect(state.error).toBe("");
    expect(state.token).toMatch(/^ss_[0-9a-f]{48}$/);
  });

  test("createTokenAction with a signed-out cookie redirects to sign-in and stores no token", async () => {
    const user = await signUp("Gus");
    await signOut(user);
    requestCookie = user.cookie;
    await expect(createTokenAction({ error: "" }, form("After sign-out"))).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
    expect(await prisma.apiToken.count({ where: { userId: user.userId } })).toBe(0);
  });

  test("revokeTokenAction with a signed-out cookie redirects and the token stays usable", async () => {
    const user = await signUp("Hal");
    requestCookie = user.cookie;
    const created = await createTokenAction({ error: "" }, form("Outlives the session"));
    expect(typeof created.token).toBe("string");
    const row = await prisma.apiToken.findFirstOrThrow({ where: { userId: user.userId } });

    await signOut(user);
    await expect(revokeTokenAction(row.id)).rejects.toThrow("NEXT_REDIRECT:/sign-in");
    expect((await bearerList(created.token!)).status).toBe(200);
  });
});
