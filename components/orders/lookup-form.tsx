"use client";

import { useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lookupOrderAction } from "@/features/orders/actions";
import { guestLookupSchema } from "@/features/orders/schemas";
import type { OrderDetailDto } from "@/features/orders/types";
import { ConfirmReceiptButton } from "./confirm-receipt-button";
import { OrderDetailView } from "./order-detail-view";

/** Look up an order by order number + contact email (guests, D11). */
export function LookupForm() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderDetailDto | null>(null);
  const [pending, setPending] = useState(false);
  // What the visitor entered; re-sent when confirming receipt (D17).
  const [query, setQuery] = useState<{ orderNumber: string; email: string } | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setFormError(null);
    setOrder(null);
    const fd = new FormData(e.currentTarget);
    const parsed = guestLookupSchema.safeParse({
      orderNumber: fd.get("orderNumber"),
      email: fd.get("email"),
    });
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setErrors(fe);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const res = await lookupOrderAction(parsed.data);
      if (res.ok) {
        setOrder(res.data);
        setQuery(parsed.data);
      } else setFormError(res.error);
    } catch {
      setFormError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  /** Reload the result after confirming receipt. */
  async function refresh() {
    if (!query) return;
    try {
      const res = await lookupOrderAction(query);
      if (res.ok) setOrder(res.data);
      else setFormError(res.error);
    } catch {
      setFormError("Something went wrong. Please try again.");
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={onSubmit} noValidate className="flex max-w-md flex-col gap-4">
        {formError ? (
          <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm text-danger">
            {formError}
          </p>
        ) : null}
        <Input
          name="orderNumber"
          label="Order number"
          placeholder="PB-000123"
          autoComplete="off"
          required
          disabled={pending}
          error={errors.orderNumber}
        />
        <Input
          name="email"
          type="email"
          label="Email used at checkout"
          autoComplete="email"
          required
          disabled={pending}
          error={errors.email}
        />
        <Button type="submit" loading={pending} icon={<Search aria-hidden className="size-4" />}>
          Find order
        </Button>
      </form>
      {order ? (
        <OrderDetailView
          order={order}
          actions={
            order.customerCanConfirmReceipt && query ? (
              <ConfirmReceiptButton guest={query} onConfirmed={refresh} />
            ) : null
          }
        />
      ) : null}
    </div>
  );
}
