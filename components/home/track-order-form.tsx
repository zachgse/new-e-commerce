"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trackOrderSchema } from "@/features/orders/schemas";

/** Order number only; opens the public tracking page for that order. */
export function TrackOrderForm() {
  const id = useId();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = trackOrderSchema.safeParse({
      orderNumber: new FormData(e.currentTarget).get("orderNumber") ?? "",
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter your order number.");
      return;
    }
    setError(undefined);
    setPending(true);
    router.push(`/orders/track/${encodeURIComponent(parsed.data.orderNumber)}`);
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
            autoComplete="off"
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
