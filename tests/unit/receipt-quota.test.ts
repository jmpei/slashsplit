// Receipt-scan quota helpers: the daily limit from the environment and the UTC day window.
import { describe, expect, test } from "vitest";
import { buildOpenApiSpec } from "@/lib/openapi";
import {
  DEFAULT_SCAN_DAILY_LIMIT,
  scanDailyLimit,
  secondsUntilNextUtcDay,
  utcDay,
} from "@/lib/receipt/quota";

describe("scanDailyLimit", () => {
  test("defaults to 20 scans when RECEIPT_SCAN_DAILY_LIMIT is unset", () => {
    expect(DEFAULT_SCAN_DAILY_LIMIT).toBe(20);
    expect(scanDailyLimit({})).toBe(20);
  });

  test("reads a whole number from RECEIPT_SCAN_DAILY_LIMIT", () => {
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: "5" })).toBe(5);
  });

  test("0 turns scanning off", () => {
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: "0" })).toBe(0);
  });

  test("keeps the default for a number Postgres can't store as an integer", () => {
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: "2147483647" })).toBe(2147483647);
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: "2147483648" })).toBe(DEFAULT_SCAN_DAILY_LIMIT);
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: "99999999999999999999999" })).toBe(DEFAULT_SCAN_DAILY_LIMIT);
  });

  test.each(["abc", "-1", "2.5", ""])("ignores %j and keeps the default", (value) => {
    expect(scanDailyLimit({ RECEIPT_SCAN_DAILY_LIMIT: value })).toBe(DEFAULT_SCAN_DAILY_LIMIT);
  });
});

describe("UTC day window", () => {
  test("an evening in Vancouver already counts toward the next UTC day", () => {
    expect(utcDay(new Date("2026-12-05T23:30:00-08:00"))).toBe("2026-12-06");
  });

  test("seconds until the next UTC midnight", () => {
    expect(secondsUntilNextUtcDay(new Date("2026-12-05T23:59:30Z"))).toBe(30);
    expect(secondsUntilNextUtcDay(new Date("2026-12-05T00:00:00Z"))).toBe(86400);
  });
});

describe("OpenAPI", () => {
  test("the scan route's 429 declares its Retry-After header", () => {
    const spec = buildOpenApiSpec() as unknown as {
      paths: Record<string, { post: { responses: Record<string, { headers?: Record<string, unknown> }> } }>;
    };
    const refused = spec.paths["/api/v1/households/{id}/receipts/scan"].post.responses["429"];
    expect(refused.headers?.["Retry-After"]).toMatchObject({ schema: { type: "integer" } });
  });
});
