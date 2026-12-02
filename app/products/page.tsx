import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { ProductFilters } from "@/components/products/product-filters";
import { ProductGrid } from "@/components/products/product-grid";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { catalogQueryToSearch, parseCatalogQuery } from "@/features/products/schemas/catalog-query";
import { getCategories, listProducts } from "@/features/products/services/catalog-service";
import { ProductsLoading } from "./loading";

export const metadata: Metadata = {
  title: "Products",
  description: "Browse and filter all Pasabuy products.",
};

async function Results({ searchParams }: { searchParams: PageProps<"/products">["searchParams"] }) {
  const query = parseCatalogQuery(await searchParams);
  const [categories, result] = await Promise.all([getCategories(), listProducts(query)]);

  // ?category= is a slug (or, for old links, a name): resolve it against the active list.
  const wanted = query.category?.toLowerCase();
  const selected = wanted
    ? (categories.find((c) => c.slug === wanted) ??
      categories.find((c) => c.name.toLowerCase() === wanted))
    : undefined;
  const filterQuery = selected ? { ...query, category: selected.slug } : query;

  const hasFilters = Boolean(
    query.q ||
      query.category ||
      query.minPriceCents !== undefined ||
      query.maxPriceCents !== undefined,
  );

  return (
    <div className="flex flex-col gap-6">
      <ProductFilters query={filterQuery} categories={categories} />
      <div className="min-w-0">
        <p role="status" className="mb-4 text-sm text-ink-muted">
          {result.total} {result.total === 1 ? "product" : "products"}
          {query.q ? <> for &ldquo;{query.q}&rdquo;</> : null}
          {query.category ? <> in {selected?.name ?? query.category}</> : null}
        </p>
        <ProductGrid
          products={result.items}
          columnsClassName="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6"
          empty={
            <EmptyState
              title="No products match"
              description={
                hasFilters
                  ? "Try changing or clearing your filters."
                  : "There are no products available right now. Please check back soon."
              }
              action={
                hasFilters || query.page > 1 ? (
                  <Link href="/products" className={buttonClasses()}>
                    <RotateCcw aria-hidden className="size-4" />
                    Clear filters
                  </Link>
                ) : undefined
              }
            />
          }
        />
        <Pagination
          className="mt-10"
          page={Math.min(result.page, result.totalPages)}
          totalPages={result.totalPages}
          hrefForPage={(p) => `/products${catalogQueryToSearch(query, { page: p })}`}
        />
      </div>
    </div>
  );
}

export default function ProductsPage(props: PageProps<"/products">) {
  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8 sm:px-10">
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Products" }]} />
      <h1 className="mt-3 mb-6 text-3xl font-bold">Products</h1>
      <Suspense fallback={<ProductsLoading />}>
        <Results searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
