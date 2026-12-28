"use client";
// Expense entry form (#6): itemized by default (every member ticked on every item; untick to slash),
// or click "Split equally" to divide the whole bill evenly. Each item ticks the taxes it carries.
import { useState, useTransition } from "react";
import { formatCents, localCalendarDay, parseDollarsToCents, type ExpenseInput } from "@/lib/schemas/expenses";
import type { Member } from "@/server/households";
import { orNetworkError } from "../../or-network-error";
import {
  buttonPrimary,
  buttonSecondary,
  card,
  chipIncluded,
  chipPlain,
  chipSlashed,
  errorText,
  field,
  h2,
  label,
} from "../../ui";
import { recordExpensePayloadAction } from "./actions";
import { toggle } from "./toggle";

type DraftItem = {
  name: string;
  priceDollars: string;
  taxRowIndexes: number[]; // indexes into the tax rows, so renaming a tax code keeps the ticks
  participantIds: string[];
};

type DraftTax = {
  code: string;
  amountDollars: string;
};

export function ExpenseForm(props: {
  householdId: string;
  currentUserId: string;
  members: Member[];
}) {
  const emptyItem: DraftItem = {
    name: "",
    priceDollars: "",
    taxRowIndexes: [],
    participantIds: props.members.map((m) => m.userId),
  };
  const [payerId, setPayerId] = useState(props.currentUserId);
  const [merchant, setMerchant] = useState("");
  const [date, setDate] = useState(() => localCalendarDay());
  const [splitMode, setSplitMode] = useState<"ITEMIZED" | "EQUAL">("ITEMIZED");
  const [equalTotalDollars, setEqualTotalDollars] = useState("");
  const [items, setItems] = useState<DraftItem[]>([emptyItem]);
  const [taxes, setTaxes] = useState<DraftTax[]>([]);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  const computedTotalCents =
    splitMode === "EQUAL"
      ? (parseDollarsToCents(equalTotalDollars) ?? 0)
      : items.reduce((sum, item) => sum + (parseDollarsToCents(item.priceDollars) ?? 0), 0) +
        taxes.reduce((sum, tax) => sum + (parseDollarsToCents(tax.amountDollars) ?? 0), 0);

  function updateItem(index: number, change: Partial<DraftItem>) {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, ...change } : item)));
  }

  function updateTax(index: number, change: Partial<DraftTax>) {
    setTaxes((prev) => prev.map((tax, i) => (i === index ? { ...tax, ...change } : tax)));
  }

  function save(
    expense: Pick<ExpenseInput, "splitMode" | "totalCents" | "items" | "taxes">,
    onSaved: () => void,
  ) {
    startTransition(async () => {
      const res = await orNetworkError(() =>
        recordExpensePayloadAction(props.householdId, { payerId, merchant, date, weights: [], ...expense }),
      );
      if (res.error) {
        setError(res.error);
        return;
      }
      setMerchant("");
      setItems([emptyItem]);
      onSaved();
    });
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");

    if (splitMode === "EQUAL") {
      const totalCents = parseDollarsToCents(equalTotalDollars);
      if (totalCents === null || totalCents <= 0) {
        setError("Enter a valid dollar total.");
        return;
      }
      save({ splitMode, totalCents, items: [], taxes: [] }, () => {
        setEqualTotalDollars("");
        setSplitMode("ITEMIZED");
      });
      return;
    }

    const parsedItems: ExpenseInput["items"] = [];
    for (const [i, item] of items.entries()) {
      const priceCents = parseDollarsToCents(item.priceDollars);
      if (priceCents === null) {
        setError(`Enter a valid price for Item ${i + 1}.`);
        return;
      }
      const taxCodes = item.taxRowIndexes.map((r) => taxes[r].code.trim()).filter(Boolean);
      parsedItems.push({
        name: item.name,
        priceCents,
        taxCodes: [...new Set(taxCodes)],
        participantIds: item.participantIds,
      });
    }

    const parsedTaxes: ExpenseInput["taxes"] = [];
    for (const [i, tax] of taxes.entries()) {
      const amountCents = parseDollarsToCents(tax.amountDollars);
      if (amountCents === null || amountCents < 0) {
        setError(`Enter a valid amount for tax ${i + 1}.`);
        return;
      }
      if (amountCents > 0 && !items.some((item) => item.taxRowIndexes.includes(i))) {
        setError(`Tick the items that carry ${tax.code.trim() || `tax ${i + 1}`}.`);
        return;
      }
      parsedTaxes.push({ code: tax.code, amountCents });
    }

    save({ splitMode, totalCents: computedTotalCents, items: parsedItems, taxes: parsedTaxes }, () =>
      setTaxes([]),
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Record an expense"
      className={card}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>Record an expense</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSplitMode("ITEMIZED")}
            className={splitMode === "ITEMIZED" ? buttonPrimary : buttonSecondary}
            aria-pressed={splitMode === "ITEMIZED"}
          >
            Itemized
          </button>
          <button
            type="button"
            onClick={() => setSplitMode("EQUAL")}
            className={splitMode === "EQUAL" ? buttonPrimary : buttonSecondary}
            aria-pressed={splitMode === "EQUAL"}
          >
            Split equally
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className={label}>
          Payer
          <select
            name="payerId"
            value={payerId}
            onChange={(e) => setPayerId(e.target.value)}
            className={field}
          >
            {props.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Merchant
          <input
            name="merchant"
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            required
            className={field}
          />
        </label>
        <label className={label}>
          Date
          <input
            type="date"
            name="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
            className={field}
          />
        </label>
      </div>

      {splitMode === "EQUAL" ? (
        <label className={label}>
          Total ($)
          <input
            name="total"
            inputMode="decimal"
            value={equalTotalDollars}
            onChange={(e) => setEqualTotalDollars(e.target.value)}
            required
            className={`${field} tabular-nums`}
          />
        </label>
      ) : (
        <>
          <div className="flex flex-col gap-3">
            {items.map((item, idx) => (
              <fieldset
                key={idx}
                className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800"
              >
                <legend className="px-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {`Item ${idx + 1}`}
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className={label}>
                    Item name
                    <input
                      value={item.name}
                      onChange={(e) => updateItem(idx, { name: e.target.value })}
                      required
                      className={field}
                    />
                  </label>
                  <label className={label}>
                    Price ($)
                    <input
                      inputMode="decimal"
                      value={item.priceDollars}
                      onChange={(e) => updateItem(idx, { priceDollars: e.target.value })}
                      required
                      className={`${field} tabular-nums`}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {props.members.map((m) => {
                    const checked = item.participantIds.includes(m.userId);
                    return (
                      <label
                        key={m.userId}
                        className={checked ? chipIncluded : chipSlashed}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            updateItem(idx, { participantIds: toggle(item.participantIds, m.userId) })
                          }
                        />
                        {m.name}
                      </label>
                    );
                  })}
                </div>
                {taxes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">Taxes</span>
                    {taxes.map((tax, taxRow) => {
                      const checked = item.taxRowIndexes.includes(taxRow);
                      return (
                        <label
                          key={taxRow}
                          className={chipPlain}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => updateItem(idx, { taxRowIndexes: toggle(item.taxRowIndexes, taxRow) })}
                          />
                          <span className="font-mono">{tax.code.trim() || `Tax ${taxRow + 1}`}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </fieldset>
            ))}
          </div>

          {taxes.map((tax, idx) => (
            <div key={idx} className="grid gap-2 sm:grid-cols-2">
              <label className={label}>
                Tax code
                <input
                  value={tax.code}
                  onChange={(e) => updateTax(idx, { code: e.target.value })}
                  className={`${field} font-mono`}
                />
              </label>
              <label className={label}>
                Tax ($)
                <input
                  inputMode="decimal"
                  value={tax.amountDollars}
                  onChange={(e) => updateTax(idx, { amountDollars: e.target.value })}
                  className={`${field} tabular-nums`}
                />
              </label>
            </div>
          ))}

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setItems((prev) => [...prev, emptyItem])} className={buttonSecondary}>
              Add item
            </button>
            <button type="button" onClick={() => setTaxes((prev) => [...prev, { code: "GST", amountDollars: "" }])} className={buttonSecondary}>
              Add tax
            </button>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <span className="text-sm font-semibold tabular-nums">Total: {formatCents(computedTotalCents)}</span>
        <button type="submit" disabled={pending} className={buttonPrimary}>
          Save expense
        </button>
      </div>

      <p role="status" aria-live="polite" className={errorText}>
        {error}
      </p>
    </form>
  );
}
