// Receipt-scan quota service: records one scan for a user on the current UTC day, atomically.
import { prisma } from "@/server/db";
import { utcDay } from "@/lib/receipt/quota";

// True when the scan may go ahead. One INSERT ... ON CONFLICT statement both creates the day's row and
// bumps it, and the WHERE stops the bump at the limit, so concurrent scans can't race past it: Postgres
// locks the conflicting row, and each waiting scan re-reads the count. A refused scan changes nothing.
export async function consumeScanQuota(userId: string, limit: number, now: Date = new Date()): Promise<boolean> {
  if (limit <= 0) return false;
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "ReceiptScanUsage" ("userId", "day", "count")
    VALUES (${userId}, ${utcDay(now)}, 1)
    ON CONFLICT ("userId", "day") DO UPDATE SET "count" = "ReceiptScanUsage"."count" + 1
    WHERE "ReceiptScanUsage"."count" < ${limit}
    RETURNING "count"`;
  return rows.length === 1;
}
