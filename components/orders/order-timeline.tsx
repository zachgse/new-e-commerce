import type { OrderHistoryDto } from "@/features/orders/types";
import { ORDER_STATUS_LABEL } from "@/features/orders/labels";
import { LocalDate } from "@/components/ui/local-date";

/** Status timeline from order_status_history (oldest first). */
export function OrderTimeline({ history }: { history: OrderHistoryDto[] }) {
  if (history.length === 0) {
    return <p className="text-sm text-ink-muted">No status updates yet.</p>;
  }
  return (
    <ol className="relative flex flex-col gap-5 border-l border-line pl-6">
      {history.map((h, i) => {
        const latest = i === history.length - 1;
        return (
          <li key={`${h.createdAt}-${i}`} className="relative">
            <span
              aria-hidden
              className={`absolute top-1 -left-[1.9rem] size-3 rounded-full border-2 border-brand ${
                latest ? "bg-brand" : "bg-white"
              }`}
            />
            <p className="text-sm font-semibold">
              {ORDER_STATUS_LABEL[h.status]}
              {latest ? <span className="sr-only"> (current)</span> : null}
            </p>
            {h.note ? <p className="text-sm text-ink-muted">{h.note}</p> : null}
            <LocalDate value={h.createdAt} withTime className="text-xs text-ink-muted" />
          </li>
        );
      })}
    </ol>
  );
}
