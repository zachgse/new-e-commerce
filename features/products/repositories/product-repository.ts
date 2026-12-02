import "server-only";
import { escapeLike } from "@/lib/utils/sql";
import { and, asc, count, desc, eq, gt, gte, ilike, lte, ne, sql, type SQL } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { products } from "@/lib/db/schema";
import type { CatalogSort } from "../schemas/catalog-query";

// READ side only. Admin writes live in a separate repository file later.
// Every query here is restricted to storefront-visible products: status = 'active'
// AND stock > 0 (PROD-09, extended 2026-12-02). Admin reads live elsewhere.

export type ProductRow = typeof products.$inferSelect;

export type ListActiveFilters = {
  q?: string;
  category?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  sort?: CatalogSort;
  page: number;
  pageSize: number;
};

export type CategoryRow = { name: string; count: number; image: string | null };

const visibleToCustomers = and(eq(products.status, "active"), gt(products.stock, 0))!;

/** Integer cents -> decimal string for comparing against the numeric column. */
function centsToDecimal(cents: number): string {
  const whole = Math.floor(cents / 100);
  return `${whole}.${String(cents % 100).padStart(2, "0")}`;
}

function orderBy(sort: CatalogSort | undefined) {
  switch (sort) {
    case "price_asc":
      return [asc(products.amount), asc(products.id)];
    case "price_desc":
      return [desc(products.amount), asc(products.id)];
    case "name_asc":
      return [asc(sql`lower(${products.name})`), asc(products.id)];
    default:
      return [desc(products.createdAt), asc(products.id)];
  }
}

export async function listActive(
  filters: ListActiveFilters,
  db: Database = defaultDb,
): Promise<{ items: ProductRow[]; total: number }> {
  const conds: SQL[] = [visibleToCustomers];
  if (filters.q) conds.push(ilike(products.name, `%${escapeLike(filters.q)}%`));
  if (filters.category) conds.push(eq(products.category, filters.category));
  if (filters.minPriceCents !== undefined)
    conds.push(gte(products.amount, centsToDecimal(filters.minPriceCents)));
  if (filters.maxPriceCents !== undefined)
    conds.push(lte(products.amount, centsToDecimal(filters.maxPriceCents)));
  const where = and(...conds);

  const pageSize = Math.max(1, filters.pageSize);
  const page = Math.max(1, filters.page);

  const [items, totalRows] = await Promise.all([
    db
      .select()
      .from(products)
      .where(where)
      .orderBy(...orderBy(filters.sort))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(products).where(where),
  ]);
  return { items, total: totalRows[0]?.n ?? 0 };
}

export async function getActiveBySlug(
  slug: string,
  db: Database = defaultDb,
): Promise<ProductRow | null> {
  const rows = await db
    .select()
    .from(products)
    .where(and(visibleToCustomers, eq(products.slug, slug)))
    .limit(1);
  return rows[0] ?? null;
}

/** Distinct categories of visible products with counts and a representative image. */
export async function listCategories(db: Database = defaultDb): Promise<CategoryRow[]> {
  const rows = await db
    .select({
      name: products.category,
      count: count(),
      // Representative image: newest visible product that has an image.
      image: sql<string | null>`(array_agg(${products.image} order by ${products.createdAt} desc) filter (where ${products.image} is not null))[1]`,
    })
    .from(products)
    .where(visibleToCustomers)
    .groupBy(products.category)
    .orderBy(asc(products.category));
  return rows.map((r) => ({ name: r.name, count: Number(r.count), image: r.image }));
}

/** Other visible products in the same category, newest first. */
export async function listRelated(
  product: Pick<ProductRow, "id" | "category">,
  limit: number,
  db: Database = defaultDb,
): Promise<ProductRow[]> {
  return db
    .select()
    .from(products)
    .where(and(visibleToCustomers, eq(products.category, product.category), ne(products.id, product.id)))
    .orderBy(desc(products.createdAt), asc(products.id))
    .limit(limit);
}

/**
 * Trending heuristic: there is no sales data yet, so "trending" is the newest
 * visible products. Swap in an order_items aggregate once sales exist.
 */
export async function listTrending(limit: number, db: Database = defaultDb): Promise<ProductRow[]> {
  return db
    .select()
    .from(products)
    .where(visibleToCustomers)
    .orderBy(desc(products.createdAt), asc(products.id))
    .limit(limit);
}
