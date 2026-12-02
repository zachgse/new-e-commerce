import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { toCents } from "@/lib/domain/money";
import { categoriesTag, productsTag, productTag } from "../cache";
import * as repo from "../repositories/product-repository";
import { parseCatalogQuery, type CatalogQuery } from "../schemas/catalog-query";
import type { CatalogCategory, CatalogPage, CatalogProduct } from "../types";

/** Row -> UI-safe DTO. Exported for tests and for the admin side to reuse. */
export function toCatalogProduct(row: repo.ProductRow): CatalogProduct {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    categoryId: row.categoryId,
    category: row.categoryName,
    categorySlug: row.categorySlug,
    image: row.image,
    priceCents: toCents(row.amount),
    stock: row.stock,
    inStock: row.stock > 0,
  };
}

// Reads are cached and tagged so admin writes can revalidateTag(productsTag)
// (or productTag(slug)). Stock changes at checkout invalidate
// productsTag, because stock changes hide/show products (stock > 0 is required
// for storefront visibility).

export async function listProducts(query: CatalogQuery): Promise<CatalogPage> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag);
  const { items, total } = await repo.listActive(query);
  return {
    items: items.map(toCatalogProduct),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

/** Live-search suggestions: same matching and visibility rules as /products?q=. */
export async function searchProducts(q: string, limit = 6): Promise<CatalogProduct[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag);
  const query = parseCatalogQuery({ q });
  if (!query.q) return [];
  const { items } = await repo.listActive({ ...query, pageSize: limit });
  return items.map(toCatalogProduct);
}

export async function getProductBySlug(slug: string): Promise<CatalogProduct | null> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag, productTag(slug));
  const row = await repo.getActiveBySlug(slug);
  return row ? toCatalogProduct(row) : null;
}

export async function getCategories(): Promise<CatalogCategory[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag, categoriesTag);
  return repo.listCategories();
}

export async function getRelatedProducts(
  product: Pick<CatalogProduct, "id" | "categoryId">,
  limit = 4,
): Promise<CatalogProduct[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag);
  return (await repo.listRelated(product, limit)).map(toCatalogProduct);
}

export async function getTrendingProducts(limit = 8): Promise<CatalogProduct[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(productsTag);
  return (await repo.listTrending(limit)).map(toCatalogProduct);
}
