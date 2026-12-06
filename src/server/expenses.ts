// Expense service (#6): create, list, view, edit and delete expenses inside a household.
// Computes shares through the pure split functions in src/lib/split/ and stores plain integer cents.
import { prisma } from "@/server/db";
import { formatCents, MAX_CENTS, type DraftEdits, type ExpenseInput } from "@/lib/schemas/expenses";
import { splitByRatio, splitEqual, splitItemized, type Share } from "@/lib/split/split-expense";
import { bumpHouseholdVersion, listMembers, NotFoundError } from "@/server/households";
import { notifyHouseholdUpdated } from "@/server/realtime";

export class ValidationError extends Error {}
export class ConflictError extends Error {}

export type ExpenseRecord = {
  id: string;
  householdId: string;
  payerId: string;
  merchant: string;
  date: string;
  totalCents: number;
  splitMode: "EQUAL" | "RATIO" | "ITEMIZED";
  status: "DRAFT" | "CONFIRMED";
  scanError: string | null;
  items: {
    id: string;
    name: string;
    priceCents: number;
    taxCodes: string[];
    participantIds: string[];
  }[];
  taxes: { code: string; amountCents: number }[];
  weights: { userId: string; weight: number }[];
  shares: Share[];
};

function computeSharesForInput(memberIds: string[], input: ExpenseInput): Share[] {
  const memberSet = new Set(memberIds);
  if (!memberSet.has(input.payerId)) {
    throw new ValidationError("The payer must be a member of this household.");
  }

  if (input.splitMode === "EQUAL") {
    if (input.totalCents <= 0) {
      throw new ValidationError("Enter a positive total amount.");
    }
    return splitEqual({ memberIds, totalCents: input.totalCents });
  }

  if (input.splitMode === "RATIO") {
    if (input.totalCents <= 0) {
      throw new ValidationError("Enter a positive total amount.");
    }
    if (input.weights.length === 0) {
      throw new ValidationError("Provide weights for the ratio split.");
    }
    for (const w of input.weights) {
      if (!memberSet.has(w.userId)) {
        throw new ValidationError("Every weighted participant must belong to this household.");
      }
    }
    return splitByRatio({ weights: input.weights, totalCents: input.totalCents });
  }

  // ITEMIZED
  if (input.items.length === 0) {
    throw new ValidationError("Add at least one item.");
  }
  const itemsSum = input.items.reduce((acc, item) => acc + item.priceCents, 0);
  const taxesSum = input.taxes.reduce((acc, tax) => acc + tax.amountCents, 0);
  if (itemsSum + taxesSum !== input.totalCents) {
    throw new ValidationError(
      `Items (${itemsSum}) plus taxes (${taxesSum}) must equal the total (${input.totalCents}).`,
    );
  }
  let shares: Share[];
  try {
    shares = splitItemized({
      memberIds,
      items: input.items.map((item) => ({
        priceCents: item.priceCents,
        taxCodes: item.taxCodes,
        participantIds: item.participantIds,
      })),
      taxes: input.taxes,
    });
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : "Invalid split.");
  }
  // Bounded items can still add up past the cap for one person when discounts land on someone else.
  // Only ITEMIZED needs this: EQUAL and RATIO shares are each at most the total, which is at most MAX_CENTS.
  if (shares.some((share) => Math.abs(share.amountCents) > MAX_CENTS)) {
    throw new ValidationError(`One person's share can be at most ${formatCents(MAX_CENTS)}.`);
  }
  return shares;
}

const expenseInclude = {
  items: {
    orderBy: { sortOrder: "asc" as const },
    include: { participants: true },
  },
  taxes: { orderBy: { sortOrder: "asc" as const } },
  weights: true,
  shares: true,
};

function formatExpense(
  row: {
    id: string;
    householdId: string;
    payerId: string;
    merchant: string;
    date: string;
    totalCents: number;
    splitMode: "EQUAL" | "RATIO" | "ITEMIZED";
    status: "DRAFT" | "CONFIRMED";
    scanError: string | null;
    items: {
      id: string;
      name: string;
      priceCents: number;
      taxCodes: string[];
      participants: { userId: string }[];
    }[];
    taxes: { code: string; amountCents: number }[];
    weights: { userId: string; weight: number }[];
    shares: { userId: string; amountCents: number }[];
  },
  memberIds: string[],
): ExpenseRecord {
  const order = new Map(memberIds.map((id, idx) => [id, idx]));
  const sortedShares = [...row.shares]
    .sort((a, b) => (order.get(a.userId) ?? 999) - (order.get(b.userId) ?? 999))
    .map((s) => ({ userId: s.userId, amountCents: s.amountCents }));
  return {
    id: row.id,
    householdId: row.householdId,
    payerId: row.payerId,
    merchant: row.merchant,
    date: row.date,
    totalCents: row.totalCents,
    splitMode: row.splitMode,
    status: row.status,
    scanError: row.scanError,
    items: row.items.map((item) => ({
      id: item.id,
      name: item.name,
      priceCents: item.priceCents,
      taxCodes: item.taxCodes,
      participantIds: item.participants
        .map((p) => p.userId)
        .sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999)),
    })),
    taxes: row.taxes.map((t) => ({ code: t.code, amountCents: t.amountCents })),
    weights: row.weights.map((w) => ({ userId: w.userId, weight: w.weight })),
    shares: sortedShares,
  };
}

export async function createExpense(
  householdId: string,
  input: ExpenseInput,
): Promise<ExpenseRecord> {
  const members = await listMembers(householdId);
  const memberIds = members.map((m) => m.userId);
  const shares = computeSharesForInput(memberIds, input);

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.expense.create({
      data: {
        householdId,
        payerId: input.payerId,
        merchant: input.merchant,
        date: input.date,
        totalCents: input.totalCents,
        splitMode: input.splitMode,
        status: "CONFIRMED",
        items: {
          create: input.items.map((item, idx) => ({
            name: item.name,
            priceCents: item.priceCents,
            taxCodes: item.taxCodes,
            sortOrder: idx,
            participants: {
              create: item.participantIds.map((userId) => ({ userId })),
            },
          })),
        },
        taxes: {
          create: input.taxes.map((tax, idx) => ({
            code: tax.code,
            amountCents: tax.amountCents,
            sortOrder: idx,
          })),
        },
        weights: {
          create: input.weights.map((w) => ({
            userId: w.userId,
            weight: w.weight,
          })),
        },
        shares: {
          create: shares.map((s) => ({
            userId: s.userId,
            amountCents: s.amountCents,
          })),
        },
      },
      include: expenseInclude,
    });
    await bumpHouseholdVersion(tx, householdId);
    return row;
  });

  await notifyHouseholdUpdated(householdId);
  return formatExpense(created, memberIds);
}

// Confirmed expenses by default; drafts (#9, #10) are listed only when asked for.
export async function listExpenses(
  householdId: string,
  status: "CONFIRMED" | "DRAFT" = "CONFIRMED",
): Promise<ExpenseRecord[]> {
  const [members, rows] = await Promise.all([
    listMembers(householdId),
    prisma.expense.findMany({
      where: { householdId, status },
      include: expenseInclude,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
  ]);
  const memberIds = members.map((m) => m.userId);
  return rows.map((row) => formatExpense(row, memberIds));
}

export async function getExpense(householdId: string, expenseId: string): Promise<ExpenseRecord> {
  const [members, row] = await Promise.all([
    listMembers(householdId),
    prisma.expense.findFirst({
      where: { id: expenseId, householdId },
      include: expenseInclude,
    }),
  ]);
  if (!row) throw new NotFoundError("Expense not found.");
  return formatExpense(row, members.map((m) => m.userId));
}

export async function updateExpense(
  householdId: string,
  expenseId: string,
  input: ExpenseInput,
): Promise<ExpenseRecord> {
  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, householdId },
  });
  if (!existing) throw new NotFoundError("Expense not found.");
  // A draft gets its edits through confirmExpense, which also writes shares and clears scanError.
  if (existing.status === "DRAFT") {
    throw new ConflictError("This expense is a draft. Send your edits with its confirm request instead.");
  }

  const members = await listMembers(householdId);
  const memberIds = members.map((m) => m.userId);
  const shares = computeSharesForInput(memberIds, input);

  const updated = await prisma.$transaction(async (tx) => {
    // Updating the expense row first locks it, so a concurrent edit waits here until this one
    // commits and its deletes then see this edit's rows. An expense deleted meanwhile matches nothing.
    // status: "CONFIRMED" would turn a future CONFIRMED → DRAFT change into a 404; revisit it then.
    const locked = await tx.expense.updateMany({
      where: { id: expenseId, householdId, status: "CONFIRMED" },
      data: {
        payerId: input.payerId,
        merchant: input.merchant,
        date: input.date,
        totalCents: input.totalCents,
        splitMode: input.splitMode,
      },
    });
    if (locked.count === 0) throw new NotFoundError("Expense not found.");
    await tx.expenseItem.deleteMany({ where: { expenseId } });
    await tx.expenseTax.deleteMany({ where: { expenseId } });
    await tx.expenseWeight.deleteMany({ where: { expenseId } });
    await tx.expenseShare.deleteMany({ where: { expenseId } });
    await bumpHouseholdVersion(tx, householdId);

    return tx.expense.update({
      where: { id: expenseId },
      data: {
        items: {
          create: input.items.map((item, idx) => ({
            name: item.name,
            priceCents: item.priceCents,
            taxCodes: item.taxCodes,
            sortOrder: idx,
            participants: {
              create: item.participantIds.map((userId) => ({ userId })),
            },
          })),
        },
        taxes: {
          create: input.taxes.map((tax, idx) => ({
            code: tax.code,
            amountCents: tax.amountCents,
            sortOrder: idx,
          })),
        },
        weights: {
          create: input.weights.map((w) => ({
            userId: w.userId,
            weight: w.weight,
          })),
        },
        shares: {
          create: shares.map((s) => ({
            userId: s.userId,
            amountCents: s.amountCents,
          })),
        },
      },
      include: expenseInclude,
    });
  });

  await notifyHouseholdUpdated(householdId);
  return formatExpense(updated, memberIds);
}

export async function deleteExpense(householdId: string, expenseId: string): Promise<void> {
  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, householdId },
  });
  if (!existing) throw new NotFoundError("Expense not found.");
  await prisma.$transaction(async (tx) => {
    await tx.expense.delete({ where: { id: expenseId } });
    await bumpHouseholdVersion(tx, householdId);
  });
  await notifyHouseholdUpdated(householdId);
}


// Confirms a DRAFT (#10): the edited receipt (or the stored draft) must have items and add up to
// its total; then shares are computed, scanError is cleared and the status becomes CONFIRMED.
export async function confirmExpense(
  householdId: string,
  expenseId: string,
  edits?: DraftEdits,
): Promise<ExpenseRecord> {
  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, householdId },
    include: expenseInclude,
  });
  if (!existing) throw new NotFoundError("Expense not found.");
  if (existing.status === "CONFIRMED") throw new ConflictError("This expense is already confirmed.");

  const memberIds = (await listMembers(householdId)).map((m) => m.userId);
  const input: ExpenseInput = {
    payerId: existing.payerId,
    merchant: edits?.merchant ?? existing.merchant,
    date: edits?.date ?? existing.date,
    splitMode: "ITEMIZED",
    totalCents: edits?.totalCents ?? existing.totalCents,
    items:
      edits?.items ??
      existing.items.map((item) => ({
        name: item.name,
        priceCents: item.priceCents,
        taxCodes: item.taxCodes,
        participantIds: item.participants.map((p) => p.userId),
      })),
    taxes: edits?.taxes ?? existing.taxes.map((t) => ({ code: t.code, amountCents: t.amountCents })),
    weights: [],
  };
  if (!input.merchant.trim()) throw new ValidationError("Enter the merchant name.");
  const shares = computeSharesForInput(memberIds, input);

  const confirmed = await prisma.$transaction(async (tx) => {
    // Only a row that is still a DRAFT flips, so two confirms racing each other cannot both win.
    const flipped = await tx.expense.updateMany({
      where: { id: expenseId, status: "DRAFT" },
      data: { status: "CONFIRMED", scanError: null },
    });
    if (flipped.count === 0) throw new ConflictError("This expense is already confirmed.");
    if (edits) {
      await tx.expenseItem.deleteMany({ where: { expenseId } });
      await tx.expenseTax.deleteMany({ where: { expenseId } });
    }
    await tx.expenseShare.deleteMany({ where: { expenseId } });
    await bumpHouseholdVersion(tx, householdId);

    return tx.expense.update({
      where: { id: expenseId },
      data: {
        merchant: input.merchant,
        date: input.date,
        totalCents: input.totalCents,
        ...(edits && {
          items: {
            create: input.items.map((item, idx) => ({
              name: item.name,
              priceCents: item.priceCents,
              taxCodes: item.taxCodes,
              sortOrder: idx,
              participants: { create: item.participantIds.map((userId) => ({ userId })) },
            })),
          },
          taxes: {
            create: input.taxes.map((tax, idx) => ({
              code: tax.code,
              amountCents: tax.amountCents,
              sortOrder: idx,
            })),
          },
        }),
        shares: {
          create: shares.map((s) => ({ userId: s.userId, amountCents: s.amountCents })),
        },
      },
      include: expenseInclude,
    });
  });

  await notifyHouseholdUpdated(householdId);
  return formatExpense(confirmed, memberIds);
}
