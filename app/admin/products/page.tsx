import { Suspense } from "react";
import type { Metadata } from "next";
import { ProductDataTable } from "@/components/admin/product-data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { listAdminCategories, listAllAdminProducts } from "@/features/products/admin/service";

export const metadata: Metadata = { title: "Products" };

function ProductsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading products">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}

/** Loads every product once; filtering, sorting and paging happen in the client table. */
async function ProductsData() {
  const admin = await requireAdminPage("/admin/products");
  const [categories, products] = await Promise.all([
    listAdminCategories(admin),
    listAllAdminProducts(admin),
  ]);
  return <ProductDataTable products={products} categories={categories} />;
}

export default function AdminProductsPage() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Products</h1>
      <Suspense fallback={<ProductsSkeleton />}>
        <ProductsData />
      </Suspense>
    </div>
  );
}
