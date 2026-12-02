import { ProductGridSkeleton } from "@/components/products/product-grid";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton for the filters + grid area (also used as the Suspense fallback). */
export function ProductsLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="hidden flex-wrap items-center gap-2 lg:flex" aria-hidden>
        {[
          "min-w-48 flex-[2]",
          "min-w-36 flex-1",
          "w-52 shrink-0",
          "min-w-36 flex-1",
          "w-40 shrink-0",
        ].map((w, i) => (
          <Skeleton key={i} className={`h-10 ${w}`} />
        ))}
      </div>
      <Skeleton className="h-10 w-28 lg:hidden" />
      <div>
        <Skeleton className="mb-4 h-4 w-24" />
        <ProductGridSkeleton
          count={12}
          columnsClassName="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6"
        />
      </div>
    </div>
  );
}

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-7xl px-6 py-8 sm:px-10">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="mt-3 mb-6 h-9 w-48" />
      <ProductsLoading />
    </div>
  );
}
