import Link from "next/link";
import { ChevronRight, Search, ShoppingBag } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PAYMENT_METHOD_LABEL } from "@/features/orders/labels";
import type { OrderSummaryDto } from "@/features/orders/types";
import { formatPHP } from "@/lib/utils/format";
import { LocalDate } from "@/components/ui/local-date";
import { OrderStatusBadge, PaymentStatusBadge } from "./status-badges";

export function OrderList({ orders }: { orders: OrderSummaryDto[] }) {
  if (orders.length === 0) {
    return (
      <EmptyState
        title="No orders yet"
        description="When you place an order it will show up here."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link href="/products" className={buttonClasses()}>
              <ShoppingBag aria-hidden className="size-4" />
              Browse products
            </Link>
            <Link href="/orders/lookup" className={buttonClasses({ variant: "outline" })}>
              <Search aria-hidden className="size-4" />
              Find an order
            </Link>
          </div>
        }
      />
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {orders.map((o) => (
        <li key={o.id}>
          <Link
            href={`/orders/${o.id}`}
            className="flex items-center gap-4 rounded-md border border-line p-4 transition-colors hover:bg-brand-50"
          >
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{o.orderNumber}</p>
              <p className="text-sm text-ink-muted">
                <LocalDate value={o.createdAt} withTime /> &middot; {o.itemCount}{" "}
                {o.itemCount === 1 ? "item" : "items"} &middot;{" "}
                {PAYMENT_METHOD_LABEL[o.paymentMethod]}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <OrderStatusBadge status={o.status} />
                <PaymentStatusBadge status={o.paymentStatus} />
              </div>
            </div>
            <p className="text-sm font-semibold">{formatPHP(o.totalCents)}</p>
            <ChevronRight aria-hidden className="size-4 text-ink-muted" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function OrderListSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="h-24 animate-pulse rounded-md bg-brand-50" />
      ))}
    </div>
  );
}
