import "server-only";
import { escapeLike } from "@/lib/utils/sql";
import { and, asc, count, desc, eq, getTableColumns, gt, gte, ilike, lte, ne, sql, type SQL } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { categories, products } from "@/lib/db/schema";
import type { CatalogSort } from "../schemas/catalog-query";

// READ side only. Admin writes live in a separate repository file later.
// Every query here is restricted to storefront-visible products: product status
// = 'active' AND stock > 0 AND category status = 'active' (PROD-09, D12, D9).
// Admin reads live elsewhere.

/** Product columns plus the joined category name/slug. */
export type ProductRow = typeof products.$inferSelect & {
  categoryName: string;
  categorySlug: string;
};

export type ListActiveFilters = {
  q?: string;
  category?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  sort?: CatalogSort;
  page: number;
  pageSize: number;
};

export type CategoryRow = { id: string; name: string; slug: string; count: number; image: string | null };

const visibleToCustomers = and(
  eq(products.status, "active"),
  gt(products.stock, 0),
  eq(categories.status, "active"),
)!;

const productColumns = {
  ...getTableColumns(products),
  categoryName: categories.name,
  categorySlug: categories.slug,
};

/**
 * ?category= value -> category id. A slug match wins; otherwise a
 * case-insensitive name match (old links). null when nothing matches.
 */
export async function resolveCategoryId(value: string, db: Database = defaultDb): Promise<string | null> {
  const bySlug = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.slug, value.toLowerCase()))
    .limit(1);
  if (bySlug[0]) return bySlug[0].id;
  const byName = await db
    .select({ id: categories.id })
    .from(categories)
    .where(sql`lower(${categories.name}) = lower(${value})`)
    .limit(1);
  return byName[0]?.id ?? null;
}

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
  if (filters.category) {
    const categoryId = await resolveCategoryId(filters.category, db);
    if (!categoryId) return { items: [], total: 0 };
    conds.push(eq(products.categoryId, categoryId));
  }
  if (filters.minPriceCents !== undefined)
    conds.push(gte(products.amount, centsToDecimal(filters.minPriceCents)));
  if (filters.maxPriceCents !== undefined)
    conds.push(lte(products.amount, centsToDecimal(filters.maxPriceCents)));
  const where = and(...conds);

  const pageSize = Math.max(1, filters.pageSize);
  const page = Math.max(1, filters.page);

  const [items, totalRows] = await Promise.all([
    db
      .select(productColumns)
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(where)
      .orderBy(...orderBy(filters.sort))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db
      .select({ n: count() })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(where),
  ]);
  return { items, total: totalRows[0]?.n ?? 0 };
}

export async function getActiveBySlug(
  slug: string,
  db: Database = defaultDb,
): Promise<ProductRow | null> {
  const rows = await db
    .select(productColumns)
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(visibleToCustomers, eq(products.slug, slug)))
    .limit(1);
  return rows[0] ?? null;
}

/** Active categories that have visible products, with counts and a representative image. */
export async function listCategories(db: Database = defaultDb): Promise<CategoryRow[]> {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      slug: categories.slug,
      count: count(),
      // Representative image: newest visible product that has an image.
      image: sql<string | null>`(array_agg(${products.image} order by ${products.createdAt} desc) filter (where ${products.image} is not null))[1]`,
    })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(visibleToCustomers)
    .groupBy(categories.id)
    .orderBy(asc(sql`lower(${categories.name})`), asc(categories.id));
  return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, count: Number(r.count), image: r.image }));
}

/** Other visible products in the same category, newest first. */
export async function listRelated(
  product: Pick<ProductRow, "id" | "categoryId">,
  limit: number,
  db: Database = defaultDb,
): Promise<ProductRow[]> {
  return db
    .select(productColumns)
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(visibleToCustomers, eq(products.categoryId, product.categoryId), ne(products.id, product.id)))
    .orderBy(desc(products.createdAt), asc(products.id))
    .limit(limit);
}

/**
 * Trending heuristic: there is no sales data yet, so "trending" is the newest
 * visible products. Swap in an order_items aggregate once sales exist.
 */
export async function listTrending(limit: number, db: Database = defaultDb): Promise<ProductRow[]> {
  return db
    .select(productColumns)
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(visibleToCustomers)
    .orderBy(desc(products.createdAt), asc(products.id))
    .limit(limit);
}
