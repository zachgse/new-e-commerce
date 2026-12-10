import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import {
  orderItems,
  orderStatusHistory,
  orders,
  products,
  users,
  type NewOrder,
  type NewOrderItem,
  type Order,
  type OrderItem,
  type OrderStatusHistory,
  type Product,
} from "@/lib/db/schema";
import { STORE_TIME_ZONE, type Courier, type OrderStatus, type PaymentMethod, type PaymentStatus } from "@/lib/domain/constants";
import { escapeLike } from "@/lib/utils/sql";

// ---------------------------------------------------------------- products

/** Lock product rows in id order (consistent order prevents deadlocks). */
export async function lockProducts(tx: DbOrTx, ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for("update");
}

/** Guarded decrement: succeeds only when enough stock remains (INV-04/05). */
export async function decrementStock(
  tx: DbOrTx,
  productId: string,
  quantity: number,
): Promise<boolean> {
  const rows = await tx
    .update(products)
    .set({ stock: sql`${products.stock} - ${quantity}` })
    .where(and(eq(products.id, productId), sql`${products.stock} >= ${quantity}`))
    .returning({ id: products.id });
  return rows.length === 1;
}

export async function incrementStock(
  tx: DbOrTx,
  productId: string,
  quantity: number,
): Promise<void> {
  await tx
    .update(products)
    .set({ stock: sql`${products.stock} + ${quantity}` })
    .where(eq(products.id, productId));
}

// ------------------------------------------------------------------ orders

export async function findOrderByIdempotencyKey(
  tx: DbOrTx,
  userId: string,
  key: string,
): Promise<Order | undefined> {
  const [row] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.idempotencyKey, key)))
    .limit(1);
  return row;
}

/** Insert; returns undefined if (user_id, idempotency_key) already exists. */
export async function insertOrderIfNew(
  tx: DbOrTx,
  values: NewOrder,
): Promise<Order | undefined> {
  const [row] = await tx
    .insert(orders)
    .values(values)
    .onConflictDoNothing({ target: [orders.userId, orders.idempotencyKey] })
    .returning();
  return row;
}

/**
 * Insert an order with a caller-chosen id (Maya checkout-first flow). Any unique
 * conflict (same id, same user + idempotency key, same Maya checkout id) yields
 * undefined instead of an error; the caller looks up which one it was.
 */
export async function insertOrderIfAbsent(
  tx: DbOrTx,
  values: NewOrder,
): Promise<Order | undefined> {
  const [row] = await tx.insert(orders).values(values).onConflictDoNothing().returning();
  return row;
}

export async function insertOrderItems(tx: DbOrTx, values: NewOrderItem[]): Promise<void> {
  if (values.length > 0) await tx.insert(orderItems).values(values);
}

export async function insertHistory(
  tx: DbOrTx,
  row: {
    orderId: string;
    status: OrderStatus;
    note?: string | null;
    changedBy?: string | null;
    /** Explicit timestamp, for rows written in one transaction that must keep their order. */
    createdAt?: Date;
  },
): Promise<void> {
  await tx.insert(orderStatusHistory).values({
    orderId: row.orderId,
    status: row.status,
    note: row.note ?? null,
    changedBy: row.changedBy ?? null,
    ...(row.createdAt ? { createdAt: row.createdAt } : {}),
  });
}

export async function lockOrder(tx: DbOrTx, orderId: string): Promise<Order | undefined> {
  const [row] = await tx
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1)
    .for("update");
  return row;
}

export async function getOrderById(db: DbOrTx, orderId: string): Promise<Order | undefined> {
  const [row] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  return row;
}

export async function getItemsForOrder(db: DbOrTx, orderId: string): Promise<OrderItem[]> {
  return db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.productId));
}

export async function getHistoryForOrder(
  db: DbOrTx,
  orderId: string,
): Promise<OrderStatusHistory[]> {
  return db
    .select()
    .from(orderStatusHistory)
    .where(eq(orderStatusHistory.orderId, orderId))
    .orderBy(asc(orderStatusHistory.createdAt), asc(orderStatusHistory.id));
}

export async function setOrderStatus(
  tx: DbOrTx,
  orderId: string,
  status: OrderStatus,
): Promise<void> {
  await tx.update(orders).set({ status }).where(eq(orders.id, orderId));
}

/** Move to `shipped` and record the courier shipment (D16) in one update. */
export async function setOrderShipped(
  tx: DbOrTx,
  orderId: string,
  shipment: { courier: Courier; trackingNumber: string },
): Promise<void> {
  await tx
    .update(orders)
    .set({
      status: "shipped",
      courier: shipment.courier,
      trackingNumber: shipment.trackingNumber,
      shippedAt: new Date(),
    })
    .where(eq(orders.id, orderId));
}

export async function setPaymentStatus(
  tx: DbOrTx,
  orderId: string,
  paymentStatus: PaymentStatus,
): Promise<void> {
  await tx.update(orders).set({ paymentStatus }).where(eq(orders.id, orderId));
}

/**
 * Store the Maya checkout id and hosted payment URL (Maya has no "get checkout"
 * API). Conditional: only the first writer wins (`maya_checkout_id IS NULL`), so a
 * concurrent or retried submission can never overwrite the stored checkout.
 * Returns true when THIS call stored it.
 */
export async function setMayaCheckout(
  db: DbOrTx,
  orderId: string,
  checkoutId: string,
  url: string,
): Promise<boolean> {
  const rows = await db
    .update(orders)
    .set({ mayaCheckoutId: checkoutId, mayaCheckoutUrl: url })
    .where(and(eq(orders.id, orderId), sql`${orders.mayaCheckoutId} is null`))
    .returning({ id: orders.id });
  return rows.length === 1;
}

/** True when the order already has a history row with exactly this note. */
export async function hasHistoryNote(tx: DbOrTx, orderId: string, note: string): Promise<boolean> {
  const rows = await tx
    .select({ id: orderStatusHistory.id })
    .from(orderStatusHistory)
    .where(and(eq(orderStatusHistory.orderId, orderId), eq(orderStatusHistory.note, note)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Idempotency guard for stock restoration (INV-06/07, database.md 9.3).
 * Returns true for exactly one caller per order: the one whose UPDATE flips
 * stock_restored_at from NULL.
 */
export async function claimStockRestore(tx: DbOrTx, orderId: string): Promise<boolean> {
  const rows = await tx
    .update(orders)
    .set({ stockRestoredAt: sql`now()` })
    .where(
      and(
        eq(orders.id, orderId),
        eq(orders.stockDeducted, true),
        sql`${orders.stockRestoredAt} is null`,
      ),
    )
    .returning({ id: orders.id });
  return rows.length === 1;
}

/** Slugs of the products in an order (for catalog cache invalidation). */
export async function getProductSlugsForOrder(db: DbOrTx, orderId: string): Promise<string[]> {
  const rows = await db
    .select({ slug: products.slug })
    .from(orderItems)
    .innerJoin(products, eq(products.id, orderItems.productId))
    .where(eq(orderItems.orderId, orderId));
  return [...new Set(rows.map((r) => r.slug))];
}

/** Active products by id (live quote for the checkout review step). */
export async function getActiveProductsByIds(db: DbOrTx, ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(products)
    .where(and(inArray(products.id, ids), eq(products.status, "active")));
}

export async function getProductSlugs(db: DbOrTx, productIds: string[]): Promise<string[]> {
  if (productIds.length === 0) return [];
  const rows = await db
    .select({ slug: products.slug })
    .from(products)
    .where(inArray(products.id, productIds));
  return rows.map((r) => r.slug);
}

// ----------------------------------------------------------------- queries

const itemCountSql = sql<number>`coalesce((select sum("order_items"."quantity") from "order_items" where "order_items"."order_id" = "orders"."id"), 0)::int`;

export type OrderListRow = Pick<
  Order,
  | "id"
  | "orderNumber"
  | "status"
  | "paymentStatus"
  | "paymentMethod"
  | "totalAmount"
  | "contactEmail"
  | "shippingName"
  | "createdAt"
> & { itemCount: number };

const listColumns = {
  id: orders.id,
  orderNumber: orders.orderNumber,
  status: orders.status,
  paymentStatus: orders.paymentStatus,
  paymentMethod: orders.paymentMethod,
  totalAmount: orders.totalAmount,
  contactEmail: orders.contactEmail,
  shippingName: orders.shippingName,
  createdAt: orders.createdAt,
  itemCount: itemCountSql,
};

export async function listOrdersByUser(
  db: DbOrTx,
  userId: string,
  limit: number,
  offset: number,
): Promise<{ rows: OrderListRow[]; total: number }> {
  const where = eq(orders.userId, userId);
  const [rows, [count]] = await Promise.all([
    db
      .select(listColumns)
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(orders).where(where),
  ]);
  return { rows: rows as OrderListRow[], total: count?.n ?? 0 };
}

export type AdminOrderFilters = {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  q?: string;
  paymentMethod?: PaymentMethod;
  /** Exact order number (case-insensitive), e.g. PB-000123. */
  orderNumber?: string;
  /** Inclusive start day, YYYY-MM-DD (Asia/Manila). */
  from?: string;
  /** Inclusive end day, YYYY-MM-DD (Asia/Manila). */
  to?: string;
};


export async function listOrdersAdmin(
  db: DbOrTx,
  filters: AdminOrderFilters,
  limit: number,
  offset: number,
): Promise<{ rows: OrderListRow[]; total: number }> {
  const conds: SQL[] = [];
  if (filters.status) conds.push(eq(orders.status, filters.status));
  if (filters.paymentStatus) conds.push(eq(orders.paymentStatus, filters.paymentStatus));
  if (filters.paymentMethod) conds.push(eq(orders.paymentMethod, filters.paymentMethod));
  if (filters.orderNumber) conds.push(eq(orders.orderNumber, filters.orderNumber.toUpperCase()));
  if (filters.q) {
    const like = `%${escapeLike(filters.q)}%`;
    const c = or(
      ilike(orders.orderNumber, like),
      ilike(orders.contactEmail, like),
      ilike(orders.shippingName, like),
    );
    if (c) conds.push(c);
  }
  if (filters.from) {
    conds.push(gte(orders.createdAt, sql`(${filters.from}::date)::timestamp at time zone ${STORE_TIME_ZONE}::text`));
  }
  if (filters.to) {
    conds.push(
      lt(orders.createdAt, sql`((${filters.to}::date + 1)::timestamp) at time zone ${STORE_TIME_ZONE}::text`),
    );
  }
  const where = conds.length > 0 ? and(...conds) : undefined;
  const [rows, [count]] = await Promise.all([
    db
      .select(listColumns)
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(orders).where(where),
  ]);
  return { rows: rows as OrderListRow[], total: count?.n ?? 0 };
}

export async function findOrderByNumber(
  db: DbOrTx,
  orderNumber: string,
): Promise<Order | undefined> {
  const [row] = await db.select().from(orders).where(eq(orders.orderNumber, orderNumber)).limit(1);
  return row;
}

export async function findOrderByNumberAndEmail(
  db: DbOrTx,
  orderNumber: string,
  email: string,
): Promise<Order | undefined> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.orderNumber, orderNumber), eq(orders.contactEmail, email)))
    .limit(1);
  return row;
}

export async function getOrderStatsRow(db: DbOrTx): Promise<{
  byStatus: { status: string; n: number }[];
  revenue: string;
  today: number;
  week: number;
}> {
  const byStatus = await db
    .select({ status: orders.status, n: sql<number>`count(*)::int` })
    .from(orders)
    .groupBy(orders.status);
  // Dates computed in SQL, Asia/Manila days. date_trunc('week') starts on Monday.
  const [agg] = await db
    .select({
      revenue: sql<string>`coalesce(sum(${orders.totalAmount}) filter (where ${orders.paymentStatus} = 'paid' and ${orders.status} <> 'cancelled'), 0)::text`,
      today: sql<number>`(count(*) filter (where ${orders.createdAt} >= (date_trunc('day', now() at time zone ${STORE_TIME_ZONE}::text) at time zone ${STORE_TIME_ZONE}::text)))::int`,
      week: sql<number>`(count(*) filter (where ${orders.createdAt} >= (date_trunc('week', now() at time zone ${STORE_TIME_ZONE}::text) at time zone ${STORE_TIME_ZONE}::text)))::int`,
    })
    .from(orders);
  return {
    byStatus,
    revenue: agg?.revenue ?? "0",
    today: agg?.today ?? 0,
    week: agg?.week ?? 0,
  };
}

/** Email of a user (audit actor snapshot when the actor object carries none). */
export async function getUserEmail(db: DbOrTx, userId: string): Promise<string | undefined> {
  const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.email;
}

// ------------------------------------------------------------ auto-delivery

/**
 * When an order was shipped: `shipped_at`, or for legacy orders without it the
 * latest `shipped` history row. Null when neither exists.
 */
export async function getShipTime(
  db: DbOrTx,
  order: Pick<Order, "id" | "shippedAt">,
): Promise<Date | null> {
  if (order.shippedAt) return order.shippedAt;
  const [row] = await db
    .select({ at: orderStatusHistory.createdAt })
    .from(orderStatusHistory)
    .where(and(eq(orderStatusHistory.orderId, order.id), eq(orderStatusHistory.status, "shipped")))
    .orderBy(desc(orderStatusHistory.createdAt))
    .limit(1);
  return row?.at ?? null;
}

/** Ids of `shipped` orders whose ship time is at or before `cutoff`, oldest first. */
export async function findAutoDeliverCandidateIds(
  db: DbOrTx,
  cutoff: Date,
  limit: number,
): Promise<string[]> {
  const shipTime = sql`coalesce(${orders.shippedAt}, (
    select max(h.created_at) from order_status_history h
    where h.order_id = ${orders.id} and h.status = 'shipped'
  ))`;
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.status, "shipped"), sql`${shipTime} <= ${cutoff.toISOString()}::timestamptz`))
    .orderBy(asc(shipTime), asc(orders.id))
    .limit(limit);
  return rows.map((r) => r.id);
}
