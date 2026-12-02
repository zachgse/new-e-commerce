import "server-only";
import { and, asc, eq, ne, sql, getTableColumns } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { categories, products } from "@/lib/db/schema";

// Admin data access for categories: ALL statuses, writes included. No delete:
// categories are archived instead (D9); products.category_id is ON DELETE RESTRICT.

export type CategoryRow = typeof categories.$inferSelect;
export type CategoryWithCount = CategoryRow & { productCount: number };
export type CategoryWrite = {
  name: string;
  slug: string;
  description: string | null;
  status: string;
};

/** Every category with its non-archived product count, A-Z. */
export async function listAllWithCounts(db: Database = defaultDb): Promise<CategoryWithCount[]> {
  return db
    .select({
      ...getTableColumns(categories),
      productCount: sql<number>`count(${products.id}) filter (where ${products.status} <> 'archived')`.mapWith(Number),
    })
    .from(categories)
    .leftJoin(products, eq(products.categoryId, categories.id))
    .groupBy(categories.id)
    .orderBy(asc(sql`lower(${categories.name})`), asc(categories.id));
}

/** id / name / status of every category (product form + filter options). */
export async function listOptions(db: Database = defaultDb) {
  return db
    .select({ id: categories.id, name: categories.name, status: categories.status })
    .from(categories)
    .orderBy(asc(sql`lower(${categories.name})`), asc(categories.id));
}

export async function findById(id: string, db: Database = defaultDb): Promise<CategoryRow | null> {
  const rows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function findWithCount(id: string, db: Database = defaultDb): Promise<CategoryWithCount | null> {
  const rows = await db
    .select({
      ...getTableColumns(categories),
      productCount: sql<number>`count(${products.id}) filter (where ${products.status} <> 'archived')`.mapWith(Number),
    })
    .from(categories)
    .leftJoin(products, eq(products.categoryId, categories.id))
    .where(eq(categories.id, id))
    .groupBy(categories.id)
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Row lock for a transaction. "update" is taken by archiving; "share" by
 * product writes that assign the category, so an archive and a concurrent
 * assignment serialize instead of racing.
 */
export async function lockById(
  id: string,
  mode: "update" | "share",
  db: Database = defaultDb,
): Promise<CategoryRow | null> {
  const rows = await db.select().from(categories).where(eq(categories.id, id)).for(mode).limit(1);
  return rows[0] ?? null;
}

/** Case-insensitive name lookup (matches the lower(name) unique index). */
export async function nameExists(name: string, excludeId?: string, db: Database = defaultDb): Promise<boolean> {
  const where = excludeId
    ? and(sql`lower(${categories.name}) = lower(${name})`, ne(categories.id, excludeId))
    : sql`lower(${categories.name}) = lower(${name})`;
  const rows = await db.select({ id: categories.id }).from(categories).where(where).limit(1);
  return rows.length > 0;
}

export async function slugExists(slug: string, excludeId?: string, db: Database = defaultDb): Promise<boolean> {
  const where = excludeId
    ? and(eq(categories.slug, slug), ne(categories.id, excludeId))
    : eq(categories.slug, slug);
  const rows = await db.select({ id: categories.id }).from(categories).where(where).limit(1);
  return rows.length > 0;
}

/** Products that are not archived and still use this category. */
export async function countNonArchivedProducts(categoryId: string, db: Database = defaultDb): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(products)
    .where(and(eq(products.categoryId, categoryId), ne(products.status, "archived")));
  return rows[0]?.n ?? 0;
}

export async function insert(values: CategoryWrite, db: Database = defaultDb): Promise<CategoryRow> {
  const [row] = await db.insert(categories).values(values).returning();
  return row;
}

export async function updateById(
  id: string,
  values: Partial<CategoryWrite>,
  db: Database = defaultDb,
): Promise<CategoryRow | null> {
  const [row] = await db.update(categories).set(values).where(eq(categories.id, id)).returning();
  return row ?? null;
}
