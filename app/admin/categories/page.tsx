import { Suspense } from "react";
import type { Metadata } from "next";
import { CategoryDataTable } from "@/components/admin/categories/category-data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { listAdminCategoriesWithCounts } from "@/features/categories/service";

export const metadata: Metadata = { title: "Categories" };

function CategoriesSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading categories">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/** Loads every category once; filtering, sorting and paging happen in the client table. */
async function CategoriesData() {
  const admin = await requireAdminPage("/admin/categories");
  const categories = await listAdminCategoriesWithCounts(admin);
  return <CategoryDataTable categories={categories} />;
}

export default function AdminCategoriesPage() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Categories</h1>
      <Suspense fallback={<CategoriesSkeleton />}>
        <CategoriesData />
      </Suspense>
    </div>
  );
}
