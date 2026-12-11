import Link from "next/link";
import { PAYMENT_METHOD_LABEL, needsRefund } from "@/features/orders/labels";
import type { AdminOrderRowDto } from "@/features/orders/types";
import { formatPHP } from "@/lib/utils/format";
import { LocalDate } from "@/components/ui/local-date";
import { OrderStatusBadge, PaymentStatusBadge, RefundNeededBadge } from "@/components/orders/status-badges";
import { cn } from "@/lib/utils/cn";
import { OrderRowAction } from "./order-row-action";

const th = "px-3 py-2.5 font-medium";

/** Admin orders table (used by the list page and the dashboard). */
export function AdminOrderTable({
  orders,
  caption = "Orders",
  compact = false,
}: {
  orders: AdminOrderRowDto[];
  caption?: string;
  compact?: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className={cn("w-full border-collapse text-left text-sm", compact ? "min-w-160" : "min-w-240")}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
          <tr>
            <th scope="col" className={th}>Order</th>
            <th scope="col" className={th}>Customer</th>
            <th scope="col" className={th}>Date</th>
            {compact ? null : (
              <th scope="col" className={cn(th, "text-right")}>Items</th>
            )}
            <th scope="col" className={cn(th, "text-right")}>Total</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={th}>Payment</th>
            {compact ? null : <th scope="col" className={th}>Method</th>}
            {compact ? null : <th scope="col" className={th}>Action</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {orders.map((o) => (
            <tr key={o.id} className="align-middle">
              <td className="px-3 py-2 font-medium whitespace-nowrap">
                <Link href={`/admin/orders/${o.id}`} className="text-brand hover:underline">
                  {o.orderNumber}
                </Link>
              </td>
              <td className="max-w-56 px-3 py-2">
                <p className="truncate">{o.shippingName}</p>
                <p className="truncate text-xs text-ink-muted">{o.contactEmail}</p>
              </td>
              <td className="px-3 py-2 whitespace-nowrap text-ink-muted">
                <LocalDate value={o.createdAt} withTime />
              </td>
              {compact ? null : <td className="px-3 py-2 text-right tabular-nums">{o.itemCount}</td>}
              <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{formatPHP(o.totalCents)}</td>
              <td className="px-3 py-2">
                <OrderStatusBadge status={o.status} />
              </td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-1">
                  <PaymentStatusBadge status={o.paymentStatus} />
                  {needsRefund(o.status, o.paymentStatus) ? <RefundNeededBadge /> : null}
                </div>
              </td>
              {compact ? null : (
                <td className="px-3 py-2 whitespace-nowrap">{PAYMENT_METHOD_LABEL[o.paymentMethod]}</td>
              )}
              {compact ? null : (
                <td className="px-3 py-2 whitespace-nowrap">
                  <OrderRowAction
                    orderId={o.id}
                    orderNumber={o.orderNumber}
                    status={o.status}
                    paymentStatus={o.paymentStatus}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
