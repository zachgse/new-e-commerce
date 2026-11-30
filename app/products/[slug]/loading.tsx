import { Skeleton } from "@/components/ui/skeleton";

export function ProductDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading product" className="grid gap-8 md:grid-cols-2">
      <Skeleton className="aspect-square w-full" />
      <div className="flex flex-col gap-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-9 w-3/4" />
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-24 w-full" />
      </div>
    </div>
  );
}

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-8 sm:px-10">
      <Skeleton className="mb-6 h-5 w-56" />
      <ProductDetailSkeleton />
    </div>
  );
}
