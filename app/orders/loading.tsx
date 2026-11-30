import { OrderListSkeleton } from "@/components/orders/order-list";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-8 sm:px-10">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="mt-3 mb-6 h-9 w-48" />
      <OrderListSkeleton />
    </div>
  );
}
