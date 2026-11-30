import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Plus, RotateCcw } from "lucide-react";
import { AdminProductFilters } from "@/components/admin/product-filters";
import { ProductTable } from "@/components/admin/product-table";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { adminProductQueryToSearch, parseAdminProductQuery } from "@/features/products/admin/query";
import { listAdminCategories, listAdminProducts } from "@/features/products/admin/service";

export const metadata: Metadata = { title: "Products" };

function ProductsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading products">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}

async function ProductsResults({
  searchParams,
}: {
  searchParams: PageProps<"/admin/products">["searchParams"];
}) {
  const admin = await requireAdminPage("/admin/products");
  const query = parseAdminProductQuery(await searchParams);
  const [categories, result] = await Promise.all([
    listAdminCategories(admin),
    listAdminProducts(admin, query),
  ]);
  const hasFilters = Boolean(query.q || query.category || query.status);

  return (
    <div className="flex flex-col gap-5">
      <AdminProductFilters query={query} categories={categories} />
      <p role="status" className="text-sm text-ink-muted">
        {result.total} {result.total === 1 ? "product" : "products"}
        {query.q ? <> matching &ldquo;{query.q}&rdquo;</> : null}
      </p>
      {result.items.length === 0 ? (
        <EmptyState
          title={hasFilters ? "No products match" : "No products yet"}
          description={
            hasFilters
              ? "Try changing or clearing your filters."
              : "Create your first product to get the store started."
          }
          action={
            hasFilters || query.page > 1 ? (
              <Link href="/admin/products" className={buttonClasses()}>
                <RotateCcw aria-hidden className="size-4" />
                Clear filters
              </Link>
            ) : (
              <Link href="/admin/products/new" className={buttonClasses()}>
                <Plus aria-hidden className="size-4" />
                New product
              </Link>
            )
          }
        />
      ) : (
        <ProductTable products={result.items} />
      )}
      <Pagination
        page={Math.min(result.page, result.totalPages)}
        totalPages={result.totalPages}
        hrefForPage={(p) => `/admin/products${adminProductQueryToSearch(query, { page: p })}`}
      />
    </div>
  );
}

export default function AdminProductsPage(props: PageProps<"/admin/products">) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Products</h1>
        <Link href="/admin/products/new" className={buttonClasses()}>
          <Plus aria-hidden className="size-4" />
          New product
        </Link>
      </div>
      <Suspense fallback={<ProductsSkeleton />}>
        <ProductsResults searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
