import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { orderItems, orderStatusHistory, orders, products } from "@/lib/db/schema";
import type { CreateOrderInput } from "@/features/orders/schemas";
import type { TestDb } from "./db";

/** The PGlite drizzle instance stands in for the node-postgres Database in services. */
export const asDb = (db: TestDb) => db as unknown as Database;

export function orderInput(
  items: { productId: string; quantity: number }[],
  over: Record<string, unknown> = {},
): CreateOrderInput {
  return {
    items,
    shipping: { name: "Juan Dela Cruz", phone: "0917 123 4567", address: "123 Rizal Street, Manila" },
    contactEmail: "Juan@Example.com",
    paymentMethod: "maya",
    idempotencyKey: randomUUID(),
    ...over,
  } as CreateOrderInput;
}

/** Turn an order into a legacy COD order (COD can no longer be chosen at checkout, but old rows stay valid). */
export async function makeLegacyCod(db: TestDb, orderId: string) {
  await db.update(orders).set({ paymentMethod: "cod" }).where(eq(orders.id, orderId));
}

export async function stockOf(db: TestDb, productId: string): Promise<number> {
  const [p] = await db.select({ s: products.stock }).from(products).where(eq(products.id, productId));
  return p.s;
}

export async function getOrder(db: TestDb, id: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return o;
}

export const itemsOf = (db: TestDb, orderId: string) =>
  db.select().from(orderItems).where(eq(orderItems.orderId, orderId));

export const historyOf = (db: TestDb, orderId: string) =>
  db.select().from(orderStatusHistory).where(eq(orderStatusHistory.orderId, orderId));

export async function counts(db: TestDb) {
  const [o, i, h] = await Promise.all([
    db.select().from(orders),
    db.select().from(orderItems),
    db.select().from(orderStatusHistory),
  ]);
  return { orders: o.length, items: i.length, history: h.length };
}

/** Run a promise expected to reject; return the error. */
export async function rejection(p: PromiseLike<unknown>): Promise<Error & { code?: string; fieldErrors?: Record<string, string> }> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected rejection but it resolved");
}
