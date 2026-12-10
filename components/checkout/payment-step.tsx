"use client";

import { CreditCard } from "lucide-react";

/** Step 3. Maya (card / e-wallet) is the only payment method. */
export function PaymentStep({
  mayaEnabled,
  error,
}: {
  mayaEnabled: boolean;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      {mayaEnabled ? (
        <div className="flex items-start gap-3 rounded-md border border-brand bg-brand-50 p-4">
          <CreditCard aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
          <p>
            <span className="block text-sm font-semibold">Maya (card / e-wallet)</span>
            <span className="block text-sm text-ink-muted">
              You will be redirected to Maya to pay securely. Your order is created once the
              payment is confirmed.
            </span>
          </p>
        </div>
      ) : (
        <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm text-danger">
          Online payment is unavailable right now, please try again later.
        </p>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
