import Link from "next/link";
import { ORDER_STATUS_LABEL } from "@/features/orders/labels";
import { ORDER_STATUSES, type OrderStatus } from "@/lib/domain/constants";
import { OrderStatusBadge } from "@/components/orders/status-badges";

export function StatusBreakdown({ counts }: { counts: Record<OrderStatus, number> }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <ul className="flex flex-col gap-3">
      {ORDER_STATUSES.map((s) => {
        const pct = total === 0 ? 0 : Math.round((counts[s] / total) * 100);
        return (
          <li key={s}>
            <Link
              href={`/admin/orders?status=${s}`}
              className="flex flex-col gap-1.5 rounded-md hover:bg-brand-50"
              aria-label={`${ORDER_STATUS_LABEL[s]}: ${counts[s]} orders. View them.`}
            >
              <span className="flex items-center justify-between text-sm">
                <OrderStatusBadge status={s} />
                <span className="tabular-nums">
                  {counts[s]} <span className="text-ink-muted">({pct}%)</span>
                </span>
              </span>
              <span aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-brand-50">
                <span className="block h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
