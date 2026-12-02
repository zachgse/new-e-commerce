import type { ReactNode } from "react";
import type { CatalogProduct } from "@/features/products/types";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils/cn";
import { ProductCard } from "./product-card";

const gridCls = "grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4";

export function ProductGrid({
  products,
  showActions = true,
  className,
  empty,
  columnsClassName,
}: {
  products: CatalogProduct[];
  showActions?: boolean;
  className?: string;
  /** Rendered instead of the grid when there are no products. */
  empty?: ReactNode;
  /** Override responsive column classes (e.g. the filtered listing uses 3 cols on desktop). */
  columnsClassName?: string;
}) {
  if (products.length === 0 && empty) return <>{empty}</>;
  return (
    <ul className={cn(columnsClassName ?? gridCls, className)}>
      {products.map((p, i) => (
        <li key={p.id} className="flex">
          <ProductCard
            product={p}
            showActions={showActions}
            priority={i < 4}
            className="w-full border border-gray-300 rounded-md p-4"
          />
        </li>
      ))}
    </ul>
  );
}

export function ProductGridSkeleton({
  count = 8,
  showActions = true,
  className,
  columnsClassName,
}: {
  count?: number;
  showActions?: boolean;
  className?: string;
  columnsClassName?: string;
}) {
  return (
    <div
      role="status"
      aria-label="Loading products"
      aria-busy="true"
      className={cn(columnsClassName ?? gridCls, className)}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3">
          <Skeleton className="aspect-square w-full" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/3" />
          {showActions ? <Skeleton className="h-8 w-full" /> : null}
        </div>
      ))}
    </div>
  );
}
