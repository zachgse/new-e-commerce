import { Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { KpiCards } from "@/components/admin/dashboard/kpi-cards";
import { LowStockList } from "@/components/admin/dashboard/low-stock-list";
import { SalesChart } from "@/components/admin/dashboard/sales-chart";
import { StatusBreakdown } from "@/components/admin/dashboard/status-breakdown";
import { AdminOrderTable } from "@/components/admin/orders/order-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { getOrderStats, listOrders } from "@/features/orders/services/order-queries";
import {
  getDailySales,
  getDashboardSummary,
  getLowStockProducts,
} from "@/features/orders/services/order-reports";
import { requireAdminPage } from "@/lib/auth/session";
import { db } from "@/lib/db/client";

export const metadata: Metadata = { title: "Dashboard" };

const RECENT_ORDERS = 10;

function Panel({
  title,
  action,
  className,
  children,
}: {
  title: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`rounded-md border border-line p-4 sm:p-5 ${className ?? ""}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Skeleton className="h-72" />
        <Skeleton className="h-72" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

async function DashboardContent() {
  const admin = await requireAdminPage("/admin");
  const [stats, summary, sales, recent, lowStock] = await Promise.all([
    getOrderStats(db, admin),
    getDashboardSummary(db, admin),
    getDailySales(db, admin),
    listOrders(db, admin, { page: 1 }),
    getLowStockProducts(db, admin),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <KpiCards
        kpis={{
          revenueCents: stats.revenueCents,
          totalOrders: stats.totalOrders,
          pendingOrders: stats.countsByStatus.pending,
          ordersToday: stats.ordersToday,
          averageOrderCents: summary.averageOrderCents,
        }}
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Sales last 14 days">
          <SalesChart points={sales} />
        </Panel>
        <Panel title="Orders by status">
          <StatusBreakdown counts={stats.countsByStatus} />
        </Panel>
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          title="Recent orders"
          action={
            <Link href="/admin/orders" className="text-sm text-brand hover:underline">
              View all
            </Link>
          }
        >
          {recent.items.length === 0 ? (
            <EmptyState
              title="No orders yet"
              description="Orders will appear here as soon as customers check out."
              className="py-8"
            />
          ) : (
            <AdminOrderTable orders={recent.items.slice(0, RECENT_ORDERS)} caption="Recent orders" compact />
          )}
        </Panel>
        <Panel
          title="Low stock"
          action={
            <Link href="/admin/products?sort=stock_asc" className="text-sm text-brand hover:underline">
              Products
            </Link>
          }
        >
          <LowStockList products={lowStock} />
        </Panel>
      </div>
    </div>
  );
}

export default function AdminDashboardPage() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardContent />
      </Suspense>
    </div>
  );
}
