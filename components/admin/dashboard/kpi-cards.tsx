import type { ReactNode } from "react";
import { CircleDollarSign, Clock, ReceiptText, ShoppingBag, TrendingUp } from "lucide-react";
import { formatPHP } from "@/lib/utils/format";

export type DashboardKpis = {
  revenueCents: number;
  totalOrders: number;
  pendingOrders: number;
  ordersToday: number;
  averageOrderCents: number;
};

function Card({ label, value, hint, icon }: { label: string; value: string; hint?: string; icon: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border border-line p-4">
      <div className="min-w-0">
        <dt className="text-sm text-ink-muted">{label}</dt>
        <dd className="mt-1 text-2xl font-bold tabular-nums">{value}</dd>
        {hint ? <p className="mt-1 text-xs text-ink-muted">{hint}</p> : null}
      </div>
      <span aria-hidden className="rounded-md bg-brand-50 p-2 text-brand">
        {icon}
      </span>
    </div>
  );
}

export function KpiCards({ kpis }: { kpis: DashboardKpis }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <Card
        label="Total revenue"
        value={formatPHP(kpis.revenueCents)}
        hint="Paid orders only"
        icon={<CircleDollarSign className="size-5" />}
      />
      <Card label="Total orders" value={String(kpis.totalOrders)} icon={<ShoppingBag className="size-5" />} />
      <Card
        label="Pending orders"
        value={String(kpis.pendingOrders)}
        hint="Waiting to be processed"
        icon={<Clock className="size-5" />}
      />
      <Card
        label="Orders today"
        value={String(kpis.ordersToday)}
        hint="Since 00:00 Manila time"
        icon={<ReceiptText className="size-5" />}
      />
      <Card
        label="Average order value"
        value={formatPHP(kpis.averageOrderCents)}
        hint="Paid orders only"
        icon={<TrendingUp className="size-5" />}
      />
    </dl>
  );
}
