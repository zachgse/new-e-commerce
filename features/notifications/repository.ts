import "server-only";
import { asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { orderItems, orders, users, type Order, type OrderItem } from "@/lib/db/schema";

export type OrderForEmail = { order: Order; items: OrderItem[]; isGuest: boolean };

/** Read-only: the order, its item snapshots, and whether the owner is an anonymous guest. */
export async function loadOrderForEmail(
  db: DbOrTx,
  orderId: string,
): Promise<OrderForEmail | null> {
  const [row] = await db
    .select({ order: orders, isAnonymous: users.isAnonymous })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.userId))
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!row) return null;
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.createdAt), asc(orderItems.productId));
  return { order: row.order, items, isGuest: row.isAnonymous === true };
}
