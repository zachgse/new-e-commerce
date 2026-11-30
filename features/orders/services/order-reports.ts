import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { AppUser } from "@/lib/auth/session";
import type { Database } from "@/lib/db/client";
import { orders, products } from "@/lib/db/schema";
import { toCents } from "@/lib/domain/money";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { LOW_STOCK_THRESHOLD } from "@/features/products/admin/types";

// Admin-only dashboard reports. Dates are computed in SQL in UTC. The schema
// has no paid_at column, so "revenue per day" buckets paid orders by the day
// they were created.

export const SALES_SERIES_DAYS = 14;

export type DailySalesPoint = {
  /** UTC day, YYYY-MM-DD. */
  date: string;
  revenueCents: number;
  orders: number;
};

export type DashboardSummary = {
  /** Orders paid and not cancelled (all time). */
  paidOrders: number;
  /** Average total of paid, non-cancelled orders, in cents (0 when none). */
  averageOrderCents: number;
};

export type LowStockProduct = {
  id: string;
  name: string;
  stock: number;
  image: string | null;
};

export async function getDashboardSummary(db: Database, actor: AppUser): Promise<DashboardSummary> {
  assertAdminActor(actor);
  const [row] = await db
    .select({
      paid: sql<number>`(count(*) filter (where ${orders.paymentStatus} = 'paid' and ${orders.status} <> 'cancelled'))::int`,
      // round(avg) on numeric(12,2) -> 2dp string, parsed exactly to cents.
      avg: sql<string>`coalesce(round(avg(${orders.totalAmount}) filter (where ${orders.paymentStatus} = 'paid' and ${orders.status} <> 'cancelled'), 2), 0)::text`,
    })
    .from(orders);
  return {
    paidOrders: row?.paid ?? 0,
    averageOrderCents: toCents(row?.avg ?? "0"),
  };
}

/** Paid-order revenue per UTC day for the last `days` days (zero-filled, oldest first). */
export async function getDailySales(
  db: Database,
  actor: AppUser,
  days: number = SALES_SERIES_DAYS,
): Promise<DailySalesPoint[]> {
  assertAdminActor(actor);
  const n = Math.min(90, Math.max(1, Math.floor(days)));
  const result = await db.execute(sql`
    select
      to_char(d.day, 'YYYY-MM-DD') as date,
      coalesce(sum(o.total_amount), 0)::text as revenue,
      count(o.id)::int as orders
    from generate_series(
      ((date_trunc('day', now() at time zone 'UTC'))::date - (${n}::int - 1))::timestamp,
      (date_trunc('day', now() at time zone 'UTC'))::date::timestamp,
      interval '1 day'
    ) as d(day)
    left join ${orders} o
      on o.payment_status = 'paid'
      and o.status <> 'cancelled'
      and (o.created_at at time zone 'UTC')::date = d.day::date
    group by d.day
    order by d.day asc
  `);
  const rows = (result as { rows: { date: string; revenue: string; orders: number }[] }).rows;
  return rows.map((r) => ({
    date: r.date,
    revenueCents: toCents(r.revenue),
    orders: Number(r.orders),
  }));
}

/** Active products at or below the low-stock threshold, lowest stock first. */
export async function getLowStockProducts(
  db: Database,
  actor: AppUser,
  limit = 8,
): Promise<LowStockProduct[]> {
  assertAdminActor(actor);
  return db
    .select({ id: products.id, name: products.name, stock: products.stock, image: products.image })
    .from(products)
    .where(and(eq(products.status, "active"), lte(products.stock, LOW_STOCK_THRESHOLD)))
    .orderBy(asc(products.stock), asc(products.name))
    .limit(limit);
}
