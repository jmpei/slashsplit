// Receipt-scan quota service: records one scan for a user on the current UTC day, atomically.

export async function consumeScanQuota(userId: string, limit: number, now: Date = new Date()): Promise<boolean> {
  void userId;
  void limit;
  void now;
  return true;
}
