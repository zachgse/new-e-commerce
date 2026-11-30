import { sql } from "drizzle-orm";
import type { createTestDb } from "@/lib/db/testing";
import { orders, products, users } from "@/lib/db/schema";

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

let n = 0;
const uniq = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

export async function insertUser(
  db: TestDb,
  over: Partial<typeof users.$inferInsert> = {},
) {
  const [u] = await db
    .insert(users)
    .values({ email: `u-${uniq()}@example.com`, ...over })
    .returning();
  return u;
}

export async function insertProduct(
  db: TestDb,
  over: Partial<typeof products.$inferInsert> = {},
) {
  const [p] = await db
    .insert(products)
    .values({
      slug: `p-${uniq()}`,
      name: "Widget",
      category: "misc",
      amount: "10.00",
      stock: 5,
      ...over,
    })
    .returning();
  return p;
}

export async function insertOrder(
  db: TestDb,
  userId: string,
  over: Partial<typeof orders.$inferInsert> = {},
) {
  const [o] = await db
    .insert(orders)
    .values({
      userId,
      contactEmail: "c@example.com",
      paymentMethod: "cod",
      subtotal: "10.00",
      shippingFee: "0",
      discountAmount: "0",
      totalAmount: "10.00",
      shippingName: "A B",
      shippingPhone: "0917",
      shippingAddress: "1 Street",
      ...over,
    })
    .returning();
  return o;
}

/** Remove all rows (children first), keep the schema, reset order numbers. */
export async function truncateAll(db: TestDb) {
  await db.execute(
    sql`truncate order_status_history, order_items, orders, products, sessions, accounts, verifications, users cascade`,
  );
  await db.execute(sql`alter sequence order_number_seq restart with 1`);
}

/** Run a statement expected to fail; return the Postgres error text. */
export async function dbError(p: PromiseLike<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as {
      message?: string;
      cause?: { message?: string; code?: string; constraint?: string };
    };
    return `${err.message ?? ""} | ${err.cause?.message ?? ""} | ${err.cause?.code ?? ""} | ${err.cause?.constraint ?? ""}`;
  }
  throw new Error("expected the statement to be rejected, but it succeeded");
}
