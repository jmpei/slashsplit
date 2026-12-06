// Request bodies and helpers for recording and editing expenses (#6). Shared by route handlers,
// server actions, and OpenAPI generation (#8). All amounts are integer cents.
import { z } from "zod";

// A repeated id would charge that person twice (participants) or break a unique key (weights).
function isUnique(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

// True for a real YYYY-MM-DD day: 2026-02-30 and 2026-13-45 are not.
export function isCalendarDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100);
  const rem = abs % 100;
  return `${sign}${currencyFormatter.format(whole + rem / 100)}`;
}

// Product limits. Cents live in Postgres int4 columns (max 2,147,483,647), and the split math multiplies
// total × weight (allocateByWeight) and tax × item price (allocateTax). With these caps every product
// stays at or below 10^14, well under 2^53, so the math is exact; the cap must stay below about 9.4e7.
export const MAX_CENTS = 10_000_000; // $100,000.00
export const MAX_WEIGHT = 10_000; // enough for basis points

const TOO_LARGE = `Each amount can be at most ${formatCents(MAX_CENTS)}.`;
export const DISCOUNT_TOO_LARGE = `A discount can be at most ${formatCents(MAX_CENTS)}.`;

// Whole cents from `min` up to MAX_CENTS. Each field names its own floor and message because forms show
// only the first issue: a total of -$200,000 should read "cannot be negative", not the cap.
export function boundedCents(min: number, minMessage: string, intMessage?: string) {
  return z.number().int(intMessage).min(min, minMessage).max(MAX_CENTS, TOO_LARGE);
}

const calendarDay = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date.")
  .refine(isCalendarDay, "Use a real calendar date.");

export const expenseItemSchema = z.object({
  name: z.string().trim().min(1, "Give every item a name.").max(100),
  priceCents: boundedCents(-MAX_CENTS, DISCOUNT_TOO_LARGE, "Item prices must be whole cents."),
  taxCodes: z.array(z.string().trim().min(1)).default([]),
  participantIds: z
    .array(z.string().trim().min(1))
    .min(1, "Tick at least one person per item.")
    .refine(isUnique, "Tick each person at most once per item."),
});

export const expenseTaxSchema = z.object({
  code: z.string().trim().min(1, "Give every tax a code.").max(20),
  amountCents: boundedCents(0, "Tax cannot be negative.", "Tax amounts must be whole cents."),
});

export const expenseWeightSchema = z.object({
  userId: z.string().trim().min(1),
  weight: z
    .number()
    .int()
    .positive("Weights must be positive whole numbers.")
    .max(MAX_WEIGHT, `Weights can be at most ${MAX_WEIGHT.toLocaleString("en-US")}.`),
});

export const expenseBody = z.object({
  payerId: z.string().trim().min(1, "Choose who paid."),
  merchant: z
    .string()
    .trim()
    .min(1, "Enter the merchant name.")
    .max(100, "Keep the merchant name under 100 characters."),
  date: calendarDay,
  splitMode: z.enum(["ITEMIZED", "EQUAL", "RATIO"]).default("ITEMIZED"),
  totalCents: boundedCents(0, "Total cannot be negative.", "Total must be whole cents."),
  items: z.array(expenseItemSchema).default([]),
  taxes: z.array(expenseTaxSchema).default([]),
  weights: z
    .array(expenseWeightSchema)
    .default([])
    .refine((weights) => isUnique(weights.map((w) => w.userId)), "Give each person one weight."),
});

export type ExpenseInput = z.infer<typeof expenseBody>;

// The reviewed receipt sent when confirming a draft (#10); it replaces the stored items and taxes.
export const draftEditsBody = expenseBody
  .pick({ merchant: true, date: true, totalCents: true, items: true, taxes: true })
  .partial({ merchant: true, date: true });

export type DraftEdits = z.infer<typeof draftEditsBody>;

export const expenseStatusQuery = z.enum(["CONFIRMED", "DRAFT"]).default("CONFIRMED");

// Builds YYYY-MM-DD in the caller's local timezone (.claude/rules/api-and-domain.md rule 7: never toISOString().slice(0, 10)).
export function localCalendarDay(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Parses a dollar string like "12.50", "6", or "-3.25" into integer cents without floats.
export function parseDollarsToCents(raw: string): number | null {
  const trimmed = raw.trim().replace(/^\$/, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const dollars = Number.parseInt(match[2], 10);
  const centsDigits = (match[3] ?? "").padEnd(2, "0");
  const cents = Number.parseInt(centsDigits, 10);
  return sign * (dollars * 100 + cents);
}
