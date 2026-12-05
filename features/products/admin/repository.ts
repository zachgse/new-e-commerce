import "server-only";
import { and, asc, count, desc, eq, getTableColumns, ilike, or, sql, type SQL } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { categories, products } from "@/lib/db/schema";
import { escapeLike } from "@/lib/utils/sql";
import type { AdminProductQuery } from "./query";

// Admin data access: ALL statuses, writes included. No delete (history
// retention, PROD-07): products are archived instead.

/** A bare products row (no join). */
export type ProductRecord = typeof products.$inferSelect;
/** Product plus its category name/status (inner join; category_id is NOT NULL). */
export type AdminProductRow = ProductRecord & { categoryName: string; categoryStatus: string };
export type AdminProductWrite = {
  slug: string;
  name: string;
  description: string | null;
  categoryId: string;
  stock: number;
  amount: string;
  status: string;
  image?: string | null;
};

const withCategory = {
  ...getTableColumns(products),
  categoryName: categories.name,
  categoryStatus: categories.status,
};

function orderBy(sort: AdminProductQuery["sort"]) {
  switch (sort) {
    case "newest":
      return [desc(products.createdAt), asc(products.id)];
    case "name_asc":
      return [asc(sql`lower(${products.name})`), asc(products.id)];
    case "price_asc":
      return [asc(products.amount), asc(products.id)];
    case "price_desc":
      return [desc(products.amount), asc(products.id)];
    case "stock_asc":
      return [asc(products.stock), asc(products.id)];
    default:
      return [desc(products.updatedAt), asc(products.id)];
  }
}

export async function listAll(
  query: AdminProductQuery,
  db: Database = defaultDb,
): Promise<{ items: AdminProductRow[]; total: number }> {
  const conds: SQL[] = [];
  if (query.q) {
    const like = `%${escapeLike(query.q)}%`;
    conds.push(or(ilike(products.name, like), ilike(products.slug, like))!);
  }
  if (query.category) conds.push(eq(products.categoryId, query.category));
  if (query.status) conds.push(eq(products.status, query.status));
  const where = conds.length ? and(...conds) : undefined;
  const pageSize = Math.max(1, query.pageSize);
  const page = Math.max(1, query.page);

  const [items, totals] = await Promise.all([
    db
      .select(withCategory)
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(where)
      .orderBy(...orderBy(query.sort))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(products).where(where),
  ]);
  return { items, total: totals[0]?.n ?? 0 };
}

/** Every product (all statuses), newest update first. For the client-side admin table. */
export async function listEvery(db: Database = defaultDb): Promise<AdminProductRow[]> {
  return db
    .select(withCategory)
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .orderBy(...orderBy("updated"));
}

export async function findById(id: string, db: Database = defaultDb): Promise<ProductRecord | null> {
  const rows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Row-lock a product (SELECT ... FOR UPDATE). Call inside a transaction. */
export async function lockById(id: string, db: Database): Promise<ProductRecord | null> {
  const rows = await db.select().from(products).where(eq(products.id, id)).limit(1).for("update");
  return rows[0] ?? null;
}

/** Product with its category name/status. */
export async function findDetailedById(id: string, db: Database = defaultDb): Promise<AdminProductRow | null> {
  const rows = await db
    .select(withCategory)
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(eq(products.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function slugExists(slug: string, db: Database = defaultDb): Promise<boolean> {
  const rows = await db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.slug, slug))
    .limit(1);
  return rows.length > 0;
}

export async function insert(values: AdminProductWrite, db: Database = defaultDb): Promise<ProductRecord> {
  const [row] = await db.insert(products).values(values).returning();
  return row;
}

export async function updateById(
  id: string,
  values: Partial<AdminProductWrite>,
  db: Database = defaultDb,
): Promise<ProductRecord | null> {
  const [row] = await db.update(products).set(values).where(eq(products.id, id)).returning();
  return row ?? null;
}

/**
 * Update only if the row still has `expectedStock` (optimistic concurrency for
 * the admin edit form). One UPDATE statement, so it is all-or-nothing: on a
 * mismatch no column (not just stock) is written. Returns null when the row is
 * missing OR its stock changed; the caller tells the two apart.
 */
export async function updateByIdIfStock(
  id: string,
  values: Partial<AdminProductWrite>,
  expectedStock: number,
  db: Database = defaultDb,
): Promise<ProductRecord | null> {
  const [row] = await db
    .update(products)
    .set(values)
    .where(and(eq(products.id, id), eq(products.stock, expectedStock)))
    .returning();
  return row ?? null;
}

/** True when the error is a Postgres unique violation (23505). */
export function isUniqueViolation(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    if ((e as { code?: unknown }).code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
