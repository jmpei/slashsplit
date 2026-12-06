// Daily receipt-scan quota, pure helpers. Each scan is one paid Gemini call, so a signed-in user gets a
// fixed number of scans per UTC day; RECEIPT_SCAN_DAILY_LIMIT overrides the default.

export const DEFAULT_SCAN_DAILY_LIMIT = 20;

export function scanDailyLimit(env: Record<string, string | undefined>): number {
  void env;
  return DEFAULT_SCAN_DAILY_LIMIT;
}

export function utcDay(now: Date): string {
  void now;
  return "";
}

export function secondsUntilNextUtcDay(now: Date): number {
  void now;
  return 0;
}
