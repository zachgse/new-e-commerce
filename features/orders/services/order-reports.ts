import "server-only";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { STORE_TIME_ZONE } from "@/lib/domain/constants";
import { ValidationError } from "@/lib/errors";
import type { AppUser } from "@/lib/auth/session";
import type { Database } from "@/lib/db/client";
import { orderItems, orders, products } from "@/lib/db/schema";
import { toCents } from "@/lib/domain/money";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { LOW_STOCK_THRESHOLD } from "@/features/products/admin/types";

// Admin-only dashboard reports. Day boundaries are computed in SQL in
// Asia/Manila (STORE_TIME_ZONE, D14). The schema has no paid_at column, so
// "revenue per day" buckets paid orders by the day they were created.

/** Longest date range a report accepts, in days (inclusive). */
export const MAX_REPORT_DAYS = 92;

export const SALES_SERIES_DAYS = 14;

export type DailySalesPoint = {
  /** Asia/Manila day, YYYY-MM-DD. */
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

/** Paid-order revenue per Asia/Manila day for the last `days` days (zero-filled, oldest first). */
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
      ((now() at time zone ${STORE_TIME_ZONE}::text)::date - (${n}::int - 1))::timestamp,
      (now() at time zone ${STORE_TIME_ZONE}::text)::date::timestamp,
      interval '1 day'
    ) as d(day)
    left join ${orders} o
      on o.payment_status = 'paid'
      and o.status <> 'cancelled'
      and (o.created_at at time zone ${STORE_TIME_ZONE}::text)::date = d.day::date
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
  threshold: number = LOW_STOCK_THRESHOLD,
): Promise<LowStockProduct[]> {
  assertAdminActor(actor);
  return db
    .select({ id: products.id, name: products.name, stock: products.stock, image: products.image })
    .from(products)
    .where(and(eq(products.status, "active"), lte(products.stock, threshold)))
    .orderBy(asc(products.stock), asc(products.name))
    .limit(limit);
}

// ------------------------------------------------- date-range reports (D14)
// Used by the admin assistant tools. All ranges are inclusive Asia/Manila
// days (YYYY-MM-DD); the SQL converts them to timestamptz bounds.

export type DateRange = { from: string; to: string };

const DAY_MS = 86_400_000;

/** Throws ValidationError unless from <= to, both real dates, and at most 92 days. */
export function assertReportRange({ from, to }: DateRange): void {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(a) || Number.isNaN(b)) {
    throw new ValidationError("Dates must be valid YYYY-MM-DD days.");
  }
  // Round-trip rejects impossible days such as 2024-02-30 (Date.parse rolls them over).
  if (new Date(a).toISOString().slice(0, 10) !== from || new Date(b).toISOString().slice(0, 10) !== to) {
    throw new ValidationError("Dates must be valid YYYY-MM-DD days.");
  }
  if (a > b) throw new ValidationError("The start date must not be after the end date.");
  if ((b - a) / DAY_MS + 1 > MAX_REPORT_DAYS) {
    throw new ValidationError(`The date range can be at most ${MAX_REPORT_DAYS} days.`);
  }
}

const rangeStart = (from: string) =>
  sql`((${from}::date)::timestamp at time zone ${STORE_TIME_ZONE}::text)`;
const rangeEnd = (to: string) =>
  sql`(((${to}::date + 1)::timestamp) at time zone ${STORE_TIME_ZONE}::text)`;

export type SalesSummary = DateRange & {
  /** Paid, non-cancelled orders in the range. */
  orders: number;
  revenueCents: number;
  /** Rounded to whole cents; 0 when there are no orders. */
  averageOrderCents: number;
  /** One entry per day in the range, zero-filled. */
  daily: DailySalesPoint[];
};

/** Revenue, order count, average order and per-day breakdown for paid, non-cancelled orders. */
export async function getSalesSummary(
  db: Database,
  actor: AppUser,
  range: DateRange,
): Promise<SalesSummary> {
  assertAdminActor(actor);
  assertReportRange(range);
  const result = await db.execute(sql`
    select
      to_char(d.day, 'YYYY-MM-DD') as date,
      coalesce(sum(o.total_amount), 0)::text as revenue,
      count(o.id)::int as orders
    from generate_series(${range.from}::timestamp, ${range.to}::timestamp, interval '1 day') as d(day)
    left join ${orders} o
      on o.payment_status = 'paid'
      and o.status <> 'cancelled'
      and (o.created_at at time zone ${STORE_TIME_ZONE}::text)::date = d.day::date
    group by d.day
    order by d.day asc
  `);
  const rows = (result as { rows: { date: string; revenue: string; orders: number }[] }).rows;
  const daily = rows.map((r) => ({
    date: r.date,
    revenueCents: toCents(r.revenue),
    orders: Number(r.orders),
  }));
  const orderCount = daily.reduce((n, p) => n + p.orders, 0);
  const revenueCents = daily.reduce((n, p) => n + p.revenueCents, 0);
  return {
    ...range,
    orders: orderCount,
    revenueCents,
    averageOrderCents: orderCount === 0 ? 0 : Math.round(revenueCents / orderCount),
    daily,
  };
}

export type TopProductRow = {
  name: string;
  quantity: number;
  revenueCents: number;
};

export type TopProductsSort = "revenue" | "quantity";

/** Best sellers from order_items of paid, non-cancelled orders (snapshot names). */
export async function getTopProducts(
  db: Database,
  actor: AppUser,
  range: DateRange,
  limit = 10,
  sortBy: TopProductsSort = "revenue",
): Promise<TopProductRow[]> {
  assertAdminActor(actor);
  assertReportRange(range);
  const n = Math.min(20, Math.max(1, Math.floor(limit)));
  const order = sortBy === "quantity" ? sql`sum(oi.quantity) desc, sum(oi.line_total) desc` : sql`sum(oi.line_total) desc, sum(oi.quantity) desc`;
  const result = await db.execute(sql`
    select
      (array_agg(oi.product_name order by o.created_at desc))[1] as name,
      sum(oi.quantity)::int as quantity,
      coalesce(sum(oi.line_total), 0)::text as revenue
    from ${orderItems} oi
    join ${orders} o on o.id = oi.order_id
    where o.payment_status = 'paid'
      and o.status <> 'cancelled'
      and o.created_at >= ${rangeStart(range.from)}
      and o.created_at < ${rangeEnd(range.to)}
    group by oi.product_id
    order by ${order}, 1 asc
    limit ${n}
  `);
  const rows = (result as { rows: { name: string; quantity: number; revenue: string }[] }).rows;
  return rows.map((r) => ({
    name: r.name,
    quantity: Number(r.quantity),
    revenueCents: toCents(r.revenue),
  }));
}

export type OrdersBreakdown = DateRange & {
  totalOrders: number;
  totalCents: number;
  byStatus: { status: string; orders: number; totalCents: number }[];
  byPayment: { paymentMethod: string; paymentStatus: string; orders: number; totalCents: number }[];
};

/** Order counts and totals (all orders, any status) grouped by status and by payment method/status. */
export async function getOrdersBreakdown(
  db: Database,
  actor: AppUser,
  range: DateRange,
): Promise<OrdersBreakdown> {
  assertAdminActor(actor);
  assertReportRange(range);
  const inRange = and(
    sql`${orders.createdAt} >= ${rangeStart(range.from)}`,
    sql`${orders.createdAt} < ${rangeEnd(range.to)}`,
  );
  const total = sql<string>`coalesce(sum(${orders.totalAmount}), 0)::text`;
  const count = sql<number>`count(*)::int`;
  const [byStatus, byPayment] = await Promise.all([
    db
      .select({ status: orders.status, orders: count, total })
      .from(orders)
      .where(inRange)
      .groupBy(orders.status)
      .orderBy(asc(orders.status)),
    db
      .select({ paymentMethod: orders.paymentMethod, paymentStatus: orders.paymentStatus, orders: count, total })
      .from(orders)
      .where(inRange)
      .groupBy(orders.paymentMethod, orders.paymentStatus)
      .orderBy(asc(orders.paymentMethod), asc(orders.paymentStatus)),
  ]);
  const statusRows = byStatus.map((r) => ({
    status: r.status,
    orders: r.orders,
    totalCents: toCents(r.total),
  }));
  return {
    ...range,
    totalOrders: statusRows.reduce((n, r) => n + r.orders, 0),
    totalCents: statusRows.reduce((n, r) => n + r.totalCents, 0),
    byStatus: statusRows,
    byPayment: byPayment.map((r) => ({
      paymentMethod: r.paymentMethod,
      paymentStatus: r.paymentStatus,
      orders: r.orders,
      totalCents: toCents(r.total),
    })),
  };
}
