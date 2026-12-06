// Product limits on money and split weights: every amount is at most $100,000.00 (10,000,000 cents)
// either way and every weight at most 10,000, so values fit the int4 columns and the split math
// (total × weight, tax × price) stays below 2^53.
import { describe, expect, test } from "vitest";
import { draftEditsBody, expenseBody } from "@/lib/schemas/expenses";
import { recordSettlementBody } from "@/lib/schemas/settlements";

const MAX = 10_000_000;

const base = { payerId: "u1", merchant: "Shop", date: "2026-11-08" };

function itemized(priceCents: number, taxCents = 0, totalCents = priceCents + taxCents) {
  return {
    ...base,
    splitMode: "ITEMIZED",
    totalCents,
    items: [{ name: "Thing", priceCents, taxCodes: [], participantIds: ["u1"] }],
    taxes: taxCents === 0 ? [] : [{ code: "GST", amountCents: taxCents }],
  };
}

function ratio(weight: number) {
  return { ...base, splitMode: "RATIO", totalCents: 1000, weights: [{ userId: "u1", weight }] };
}

function messages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return (result.error?.issues ?? []).map((issue) => issue.message).join(" ");
}

describe("expenseBody bounds", () => {
  test("rejects a total one cent past $100,000.00 and names the limit", () => {
    const result = expenseBody.safeParse({ ...base, splitMode: "EQUAL", totalCents: MAX + 1 });
    expect(result.success).toBe(false);
    expect(messages(result)).toContain("$100,000.00");
  });

  test("rejects a total past the int4 column (2147483648)", () => {
    expect(expenseBody.safeParse({ ...base, splitMode: "EQUAL", totalCents: 2147483648 }).success).toBe(
      false,
    );
  });

  test("rejects an item price past the limit either way", () => {
    expect(expenseBody.safeParse(itemized(MAX + 1, 0, 0)).success).toBe(false);
    expect(expenseBody.safeParse(itemized(-MAX - 1, 0, 0)).success).toBe(false);
  });

  test("rejects a tax amount past the limit", () => {
    expect(expenseBody.safeParse(itemized(0, MAX + 1, 0)).success).toBe(false);
  });

  test("accepts a total, a price, a discount and a tax exactly at the limit", () => {
    expect(expenseBody.safeParse({ ...base, splitMode: "EQUAL", totalCents: MAX }).success).toBe(true);
    expect(expenseBody.safeParse(itemized(MAX)).success).toBe(true);
    expect(expenseBody.safeParse(itemized(-MAX, 0, 0)).success).toBe(true);
    expect(expenseBody.safeParse(itemized(0, MAX)).success).toBe(true);
  });

  test("rejects a weight past 10,000 and accepts 10,000", () => {
    expect(expenseBody.safeParse(ratio(10_001)).success).toBe(false);
    expect(expenseBody.safeParse(ratio(1e15)).success).toBe(false);
    expect(expenseBody.safeParse(ratio(10_000)).success).toBe(true);
  });
});

describe("draftEditsBody bounds", () => {
  test("rejects a confirmed total one cent past the limit", () => {
    const result = draftEditsBody.safeParse({ totalCents: MAX + 1, items: [], taxes: [] });
    expect(result.success).toBe(false);
  });
});

describe("recordSettlementBody bounds", () => {
  const transfer = { fromUserId: "u1", toUserId: "u2" };

  test("rejects an amount past the limit and accepts one at it", () => {
    expect(recordSettlementBody.safeParse({ ...transfer, amountCents: 2147483648 }).success).toBe(false);
    expect(recordSettlementBody.safeParse({ ...transfer, amountCents: MAX + 1 }).success).toBe(false);
    expect(recordSettlementBody.safeParse({ ...transfer, amountCents: MAX }).success).toBe(true);
  });
});
