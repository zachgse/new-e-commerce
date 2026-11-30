"use client";

import { Banknote, CreditCard } from "lucide-react";
import type { PaymentMethod } from "@/lib/domain/constants";
import { cn } from "@/lib/utils/cn";

const OPTIONS: Record<
  PaymentMethod,
  { label: string; description: string; icon: typeof Banknote }
> = {
  cod: {
    label: "Cash on delivery",
    description: "Pay in cash when your order arrives.",
    icon: Banknote,
  },
  stripe: {
    label: "Card (Stripe)",
    description: "You will be redirected to Stripe to pay securely. Your order is held for 30 minutes.",
    icon: CreditCard,
  },
};

/** Step 3. Card payment is offered only when the server reports Stripe is enabled. */
export function PaymentStep({
  value,
  stripeEnabled,
  disabled,
  error,
  onChange,
}: {
  value: PaymentMethod;
  stripeEnabled: boolean;
  disabled?: boolean;
  error?: string;
  onChange: (method: PaymentMethod) => void;
}) {
  const methods: PaymentMethod[] = stripeEnabled ? ["cod", "stripe"] : ["cod"];
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-3">
      <legend className="sr-only">Payment method</legend>
      {methods.map((m) => {
        const { label, description, icon: Icon } = OPTIONS[m];
        const selected = value === m;
        return (
          <label
            key={m}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border p-4 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60",
              selected ? "border-brand bg-brand-50" : "border-line hover:bg-brand-50",
            )}
          >
            <input
              type="radio"
              name="paymentMethod"
              value={m}
              checked={selected}
              onChange={() => onChange(m)}
              className="mt-1 accent-brand"
            />
            <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
            <span>
              <span className="block text-sm font-semibold">{label}</span>
              <span className="block text-sm text-ink-muted">{description}</span>
            </span>
          </label>
        );
      })}
      {!stripeEnabled ? (
        <p className="text-xs text-ink-muted">Card payment is not available right now.</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
