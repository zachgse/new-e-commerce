import { formatPHP } from "@/lib/utils/format";

/** Totals shown while checking out. Display only; the server recalculates (ORD-13). */
export function CheckoutSummary({
  subtotalCents,
  shippingFeeCents,
  itemCount,
}: {
  subtotalCents: number;
  shippingFeeCents: number;
  itemCount: number;
}) {
  return (
    <aside
      aria-label="Order summary"
      className="h-fit rounded-md border border-line p-4 sm:p-5 lg:sticky lg:top-[calc(var(--header-h)+1rem)]"
    >
      <h2 className="mb-3 text-base font-semibold">Order summary</h2>
      <dl className="flex flex-col gap-2 text-sm">
        <div className="flex justify-between">
          <dt className="text-ink-muted">
            Subtotal ({itemCount} {itemCount === 1 ? "item" : "items"})
          </dt>
          <dd>{formatPHP(subtotalCents)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-muted">Shipping</dt>
          <dd>{shippingFeeCents > 0 ? formatPHP(shippingFeeCents) : "Free"}</dd>
        </div>
        <div className="mt-1 flex justify-between border-t border-line pt-3 text-base font-semibold">
          <dt>Total</dt>
          <dd>{formatPHP(subtotalCents + shippingFeeCents)}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-ink-muted">
        Prices and stock are confirmed again when you place the order.
      </p>
    </aside>
  );
}
