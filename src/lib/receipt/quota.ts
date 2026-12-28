// Daily receipt-scan quota, pure helpers. Each scan is one paid Gemini call, so a signed-in user gets a
// fixed number of scans per UTC day; RECEIPT_SCAN_DAILY_LIMIT overrides the default.

export const DEFAULT_SCAN_DAILY_LIMIT = 20;

// The count column is a Postgres integer, so a larger limit would make every scan fail.
const POSTGRES_INT4_MAX = 2_147_483_647;

// A whole number from RECEIPT_SCAN_DAILY_LIMIT (0 turns scanning off); anything else, or a number too
// large for the count column, keeps the default.
export function scanDailyLimit(env: Record<string, string | undefined>): number {
  const raw = env.RECEIPT_SCAN_DAILY_LIMIT;
  if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_SCAN_DAILY_LIMIT;
  const limit = Number(raw);
  return limit <= POSTGRES_INT4_MAX ? limit : DEFAULT_SCAN_DAILY_LIMIT;
}

// The quota window is the UTC day on purpose: one server-side window for every user, whatever their
// time zone. (Expense dates are local calendar days; this is not one.)
export function utcDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

export function secondsUntilNextUtcDay(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((next - now.getTime()) / 1000);
}
