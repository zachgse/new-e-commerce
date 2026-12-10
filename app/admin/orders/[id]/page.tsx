import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { OrderAdminControls } from "@/components/admin/orders/order-controls";
import { OrderDetailView } from "@/components/orders/order-detail-view";
import { Skeleton } from "@/components/ui/skeleton";
import { getOrderDetail } from "@/features/orders/services/order-queries";
import { requireAdminPage } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";

export const metadata: Metadata = { title: "Order details" };

async function AdminOrder({ params }: { params: PageProps<"/admin/orders/[id]">["params"] }) {
  const { id } = await params;
  const admin = await requireAdminPage(`/admin/orders/${id}`);
  let order;
  try {
    order = await getOrderDetail(db, admin, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return (
    <div className="flex flex-col gap-6">
      <OrderAdminControls
        orderId={order.id}
        orderNumber={order.orderNumber}
        status={order.status}
        paymentStatus={order.paymentStatus}
      />
      <OrderDetailView order={order} />
    </div>
  );
}

function OrderSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading order">
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

export default function AdminOrderPage(props: PageProps<"/admin/orders/[id]">) {
  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/admin/orders"
        className="inline-flex items-center gap-1.5 self-start text-sm text-brand hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All orders
      </Link>
      <Suspense fallback={<OrderSkeleton />}>
        <AdminOrder params={props.params} />
      </Suspense>
    </div>
  );
}
