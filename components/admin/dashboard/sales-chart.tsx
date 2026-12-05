import type { DailySalesPoint } from "@/features/orders/services/order-reports";
import { formatPHP } from "@/lib/utils/format";

const W = 700;
const H = 220;
const PAD = { top: 12, right: 8, bottom: 28, left: 8 };

function dayLabel(date: string): string {
  const [, m, d] = date.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/**
 * Paid revenue per Manila day as a plain SVG bar chart. The chart is a labelled
 * image; the same numbers are available as a table (details) for screen
 * readers and keyboard users.
 */
export function SalesChart({ points }: { points: DailySalesPoint[] }) {
  const total = points.reduce((n, p) => n + p.revenueCents, 0);
  const max = Math.max(...points.map((p) => p.revenueCents), 0);
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / Math.max(points.length, 1);
  const barW = slot * 0.62;
  const summary = `Paid sales for the last ${points.length} days: ${formatPHP(total)} in total. Highest day ${formatPHP(max)}.`;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-muted">
        {total === 0 ? "No paid sales in this period." : `${formatPHP(total)} in paid sales (Manila days).`}
      </p>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={summary}
        className="h-auto w-full text-brand"
        preserveAspectRatio="xMidYMid meet"
      >
        <line
          x1={PAD.left}
          x2={W - PAD.right}
          y1={PAD.top + innerH}
          y2={PAD.top + innerH}
          className="stroke-line"
          strokeWidth={1}
        />
        {points.map((p, i) => {
          const h = max === 0 ? 0 : Math.max(p.revenueCents > 0 ? 2 : 0, (p.revenueCents / max) * innerH);
          const x = PAD.left + i * slot + (slot - barW) / 2;
          const y = PAD.top + innerH - h;
          return (
            <g key={p.date}>
              <rect x={x} y={y} width={barW} height={h} rx={2} className="fill-current">
                <title>{`${p.date}: ${formatPHP(p.revenueCents)} (${p.orders} ${p.orders === 1 ? "order" : "orders"})`}</title>
              </rect>
              {i % 2 === 0 || points.length <= 7 ? (
                <text
                  x={x + barW / 2}
                  y={H - 8}
                  textAnchor="middle"
                  className="fill-ink-muted"
                  fontSize={11}
                >
                  {dayLabel(p.date)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <details className="text-sm">
        <summary className="cursor-pointer text-brand hover:underline">View as table</summary>
        <div className="mt-2 overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-72 border-collapse text-left">
            <caption className="sr-only">Paid sales per day, last {points.length} days</caption>
            <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Day (Manila)</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Orders</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {points.map((p) => (
                <tr key={p.date}>
                  <th scope="row" className="px-3 py-1.5 font-normal">{p.date}</th>
                  <td className="px-3 py-1.5 text-right tabular-nums">{p.orders}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatPHP(p.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
