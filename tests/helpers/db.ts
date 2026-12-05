import { sql } from "drizzle-orm";
import type { createTestDb } from "@/lib/db/testing";
import { categories, orders, products, users } from "@/lib/db/schema";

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

export async function insertCategory(
  db: TestDb,
  over: Partial<typeof categories.$inferInsert> = {},
) {
  const id = uniq();
  const [c] = await db
    .insert(categories)
    .values({ name: `Category ${id}`, slug: `category-${id}`, ...over })
    .returning();
  return c;
}

const slugOf = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || uniq();

/**
 * Insert a product. `category` is a shorthand: the category with that name
 * (case-insensitive) is reused or created as active. An explicit `categoryId`
 * wins; with neither, the default "misc" category is used.
 */
export async function insertProduct(
  db: TestDb,
  over: Partial<typeof products.$inferInsert> & { category?: string } = {},
) {
  const { category = "misc", ...rest } = over;
  let categoryId = rest.categoryId;
  if (!categoryId) {
    // Race-safe so parallel fixtures can share the default category.
    await db.execute(
      sql`insert into categories (name, slug) values (${category}, ${slugOf(category)}) on conflict do nothing`,
    );
    const found = await db.execute(
      sql`select id from categories where lower(name) = lower(${category}) limit 1`,
    );
    categoryId = (found.rows as { id: string }[])[0].id;
  }
  const [p] = await db
    .insert(products)
    .values({
      slug: `p-${uniq()}`,
      name: "Widget",
      amount: "10.00",
      stock: 5,
      ...rest,
      categoryId,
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
    sql`truncate order_status_history, order_items, orders, products, categories, sessions, accounts, verifications, users cascade`,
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

export const FIXTURE_ADMIN_ID = "11111111-1111-4111-8111-111111111111";
export const FIXTURE_ADMIN_EMAIL = "a@x.com";

/** Insert the users row behind the fixture admin (admin_audit_logs.actor_id is a foreign key). */
export async function insertFixtureAdmin(db: TestDb) {
  const [u] = await db
    .insert(users)
    .values({ id: FIXTURE_ADMIN_ID, email: FIXTURE_ADMIN_EMAIL, role: "admin" })
    .returning();
  return u;
}
