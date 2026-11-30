import { ProductGridSkeleton } from "@/components/products/product-grid";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton for the filters + grid area (also used as the Suspense fallback). */
export function ProductsLoading() {
  return (
    <div className="grid gap-8 lg:grid-cols-[16rem_1fr]">
      <div className="hidden flex-col gap-4 lg:flex" aria-hidden>
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
      <div>
        <Skeleton className="mb-4 h-4 w-24" />
        <ProductGridSkeleton
          count={6}
          columnsClassName="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3"
        />
      </div>
    </div>
  );
}

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-8 sm:px-10">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="mt-3 mb-6 h-9 w-48" />
      <ProductsLoading />
    </div>
  );
}
