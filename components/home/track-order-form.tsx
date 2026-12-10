"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trackOrderSchema } from "@/features/orders/schemas";

const ORDER_PREFIX = "PB";
const ORDER_DIGITS = 6; // order numbers are PB- + at least 6 zero-padded digits
const MAX_DIGITS = 12;

/**
 * Formats as the user types: uppercase, drops spaces/punctuation, and inserts
 * the "PB-" prefix and dash ("pb123" / "123" -> "PB-123").
 */
function formatOrderInput(raw: string): string {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const [, letters = "", digits = ""] = compact.match(/^([A-Z]{0,2})[A-Z]*(\d*)/) ?? [];
  const trimmedDigits = digits.slice(0, MAX_DIGITS);
  if (!trimmedDigits) return letters;
  return `${letters || ORDER_PREFIX}-${trimmedDigits}`;
}

/** Final form on submit: zero-pads the digits ("PB-123" -> "PB-000123"). */
function completeOrderNumber(value: string): string {
  const match = value.match(/^([A-Z]+)-(\d+)$/);
  return match ? `${match[1]}-${match[2].padStart(ORDER_DIGITS, "0")}` : value;
}

/** Order number only; opens the public tracking page for that order. */
export function TrackOrderForm() {
  const id = useId();
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const orderNumber = completeOrderNumber(value);
    setValue(orderNumber);
    const parsed = trackOrderSchema.safeParse({ orderNumber });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter your order number.");
      return;
    }
    setError(undefined);
    // A transition (not a manual flag) so pending clears once navigation commits;
    // with cacheComponents the page is kept alive via <Activity>, and a manual flag
    // would still read `true` when the user navigates back.
    startTransition(() => {
      router.push(`/orders/track/${encodeURIComponent(parsed.data.orderNumber)}`);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mx-auto flex w-full max-w-lg flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <label htmlFor={id} className="sr-only">
            Order number
          </label>
          <input
            id={id}
            name="orderNumber"
            value={value}
            onChange={(e) => {
              setValue(formatOrderInput(e.target.value));
              if (error) setError(undefined);
            }}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder="PB-000123"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            className="h-12 w-full rounded-md border border-line bg-white px-3 text-sm text-black placeholder:text-ink-muted focus-visible:border-brand aria-invalid:border-danger"
          />
        </div>
        <Button type="submit" size="lg" loading={pending} icon={<Search aria-hidden className="size-4" />}>
          Find order
        </Button>
      </div>
      <p id={`${id}-error`} role="alert" className="min-h-5 text-left text-sm text-danger">
        {error}
      </p>
    </form>
  );
}
