import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { AdminOrderFilters } from "@/components/admin/orders/order-filters";
import { AdminOrderTable } from "@/components/admin/orders/order-table";
import { orderFiltersToSearch, parseOrderFilters } from "@/components/admin/orders/query";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { getOrderStats, listOrders } from "@/features/orders/services/order-queries";
import { requireAdminPage } from "@/lib/auth/session";
import { db } from "@/lib/db/client";

export const metadata: Metadata = { title: "Orders" };

function OrdersSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading orders">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}

async function OrdersResults({
  searchParams,
}: {
  searchParams: PageProps<"/admin/orders">["searchParams"];
}) {
  const admin = await requireAdminPage("/admin/orders");
  const filters = parseOrderFilters(await searchParams);
  const [stats, result] = await Promise.all([
    getOrderStats(db, admin),
    listOrders(db, admin, filters),
  ]);
  const hasFilters = Boolean(
    filters.status || filters.paymentStatus || filters.q || filters.from || filters.to,
  );

  return (
    <div className="flex flex-col gap-5">
      <AdminOrderFilters filters={filters} counts={stats.countsByStatus} />
      <p role="status" className="text-sm text-ink-muted">
        {result.total} {result.total === 1 ? "order" : "orders"}
        {filters.q ? <> matching &ldquo;{filters.q}&rdquo;</> : null}
      </p>
      {result.items.length === 0 ? (
        <EmptyState
          title={hasFilters ? "No orders match" : "No orders yet"}
          description={
            hasFilters
              ? "Try changing or clearing your filters."
              : "Orders will appear here as soon as customers check out."
          }
          action={
            hasFilters || filters.page > 1 ? (
              <Link href="/admin/orders" className={buttonClasses()}>
                <RotateCcw aria-hidden className="size-4" />
                Clear filters
              </Link>
            ) : undefined
          }
        />
      ) : (
        <AdminOrderTable orders={result.items} />
      )}
      <Pagination
        page={Math.min(result.page, result.totalPages)}
        totalPages={result.totalPages}
        hrefForPage={(p) => `/admin/orders${orderFiltersToSearch(filters, { page: p })}`}
      />
    </div>
  );
}

export default function AdminOrdersPage(props: PageProps<"/admin/orders">) {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Orders</h1>
      <Suspense fallback={<OrdersSkeleton />}>
        <OrdersResults searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
