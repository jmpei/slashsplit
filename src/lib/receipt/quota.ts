// Daily receipt-scan quota, pure helpers. Each scan is one paid Gemini call, so a signed-in user gets a
// fixed number of scans per UTC day; RECEIPT_SCAN_DAILY_LIMIT overrides the default.

export const DEFAULT_SCAN_DAILY_LIMIT = 20;

// A whole number from RECEIPT_SCAN_DAILY_LIMIT (0 turns scanning off); anything else keeps the default.
export function scanDailyLimit(env: Record<string, string | undefined>): number {
  const raw = env.RECEIPT_SCAN_DAILY_LIMIT;
  return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : DEFAULT_SCAN_DAILY_LIMIT;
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
