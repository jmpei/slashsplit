// Shared pieces for /api/v1 route handlers: who is calling, the membership check, body parsing,
// and error responses with one shape ({ error }). The tokens page and its server actions also use
// databaseSessionUserId.
import type { z } from "zod";
import { auth } from "@/server/auth";
import { ConflictError, ValidationError } from "@/server/expenses";
import { isMember, NotFoundError } from "@/server/households";
import { userIdForToken } from "@/server/tokens";

export const unauthorized = () => Response.json({ error: "Sign in first." }, { status: 401 });
// A household that doesn't exist also answers 403, so callers can't probe which ids exist.
export const forbidden = () =>
  Response.json({ error: "You’re not a member of this household." }, { status: 403 });
export const notFound = (message: string) => Response.json({ error: message }, { status: 404 });
export const badRequest = (message: string) => Response.json({ error: message }, { status: 400 });
const conflict = (message: string) => Response.json({ error: message }, { status: 409 });

// The response for an error a service throws on purpose; anything else is rethrown as a 500.
export function serviceErrorResponse(error: unknown): Response {
  if (error instanceof NotFoundError) return notFound(error.message);
  if (error instanceof ConflictError) return conflict(error.message);
  if (error instanceof ValidationError) return badRequest(error.message);
  throw error;
}

// The token in an `Authorization: Bearer <token>` header, or null. The scheme name is
// case-insensitive (RFC 7235).
function bearerToken(request: Request): string | null {
  const match = /^bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  return match ? match[1].trim() : null;
}

async function sessionUserId(request: Request): Promise<string | null> {
  const session = await auth.api.getSession({ headers: request.headers });
  return session?.user.id ?? null;
}

// Reads the Session row instead of trusting the signed cookie cache, which stays valid for up to
// 5 min after sign-out deletes the row. For calls that must stop the moment the session ends.
export async function databaseSessionUserId(headers: Headers): Promise<string | null> {
  const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  return session?.user.id ?? null;
}

// A Bearer API token (#13) takes precedence over the session cookie; an unknown token is a 401.
export async function currentUserId(request: Request): Promise<string | null> {
  const token = bearerToken(request);
  return token !== null ? userIdForToken(token) : sessionUserId(request);
}

// Token management (#13) takes the browser session only, so a leaked token cannot mint a fresh one
// that outlives revoking it, and checks the Session row, so a cookie kept after sign-out cannot
// either. Returns the caller's user id, or the 401/403 response to send instead.
export async function requireSession(request: Request): Promise<{ userId: string } | Response> {
  if (bearerToken(request) !== null) {
    return Response.json(
      { error: "API tokens can’t manage tokens. Use the browser session at /settings/tokens." },
      { status: 403 },
    );
  }
  const userId = await databaseSessionUserId(request.headers);
  return userId ? { userId } : unauthorized();
}

// Returns the caller's user id, or the 401/403 response to send instead.
export async function authorizeMember(
  request: Request,
  householdId: string,
): Promise<{ userId: string } | Response> {
  const userId = await currentUserId(request);
  if (!userId) return unauthorized();
  if (!(await isMember(userId, householdId))) return forbidden();
  return { userId };
}

export async function parseBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ data: T } | Response> {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return badRequest("Send a JSON body.");
  }
  const result = schema.safeParse(json);
  if (!result.success) return badRequest(result.error.issues.map((i) => i.message).join(" "));
  return { data: result.data };
}
