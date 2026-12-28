"use client";
// Create-a-household and join-with-a-code forms. Errors, including a request that never reaches the
// server, are announced in a status region.
import { useActionState } from "react";
import { orNetworkError } from "../or-network-error";
import { buttonPrimary, card, errorText, field, h2, label } from "../ui";
import { createHouseholdAction, joinHouseholdAction, type FormState } from "./actions";

const initial: FormState = { error: "" };

function HouseholdForm(props: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  formLabel: string;
  label: string;
  name: string;
  submit: string;
  autoCapitalize?: string;
}) {
  const [state, formAction, pending] = useActionState(
    (prev: FormState, form: FormData) => orNetworkError(() => props.action(prev, form)),
    initial,
  );
  return (
    <form action={formAction} aria-label={props.formLabel} className={card}>
      <h2 className={h2}>{props.formLabel}</h2>
      <label className={label}>
        {props.label}
        <input name={props.name} required className={field} autoCapitalize={props.autoCapitalize} />
      </label>
      <button type="submit" className={buttonPrimary} disabled={pending}>
        {props.submit}
      </button>
      <p role="status" aria-live="polite" className={errorText}>
        {state.error}
      </p>
    </form>
  );
}

export function HouseholdForms() {
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <HouseholdForm
        action={createHouseholdAction}
        formLabel="Create a household"
        label="Household name"
        name="name"
        submit="Create household"
      />
      <HouseholdForm
        action={joinHouseholdAction}
        formLabel="Join a household"
        label="Invite code"
        name="inviteCode"
        submit="Join household"
        autoCapitalize="characters"
      />
    </div>
  );
}
