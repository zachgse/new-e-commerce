import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CancelOrderButton } from "@/components/orders/cancel-order-button";
import { PayNowButton } from "@/components/orders/pay-now-button";
import { OrderDetailView } from "@/components/orders/order-detail-view";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Skeleton } from "@/components/ui/skeleton";
import { getOrderDetail } from "@/features/orders/services/order-queries";
import { isStripeEnabled } from "@/features/payments";
import { requireUserPage } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";

export const metadata: Metadata = { title: "Order details" };

type Params = Promise<{ id: string }>;

async function Order({ params }: { params: Params }) {
  const { id } = await params;
  const user = await requireUserPage(`/orders/${id}`);
  let order;
  try {
    order = await getOrderDetail(db, user, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound(); // never reveal whether it exists
    throw err;
  }
  const canPay =
    !order.viewerIsAdmin &&
    isStripeEnabled() &&
    order.paymentMethod === "stripe" &&
    order.status === "pending" &&
    (order.paymentStatus === "unpaid" || order.paymentStatus === "failed");
  return (
    <OrderDetailView
      order={order}
      actions={
        canPay || order.customerCanCancel ? (
          <div className="flex flex-wrap gap-2">
            {canPay ? <PayNowButton orderId={order.id} /> : null}
            {order.customerCanCancel ? <CancelOrderButton orderId={order.id} /> : null}
          </div>
        ) : null
      }
    />
  );
}

function OrderSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-hidden>
      <Skeleton className="h-9 w-64" />
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  );
}

export default function OrderPage(props: { params: Params }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8 sm:px-10">
      <div className="mb-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "My orders", href: "/orders" },
            { label: "Order" },
          ]}
        />
      </div>
      <Suspense fallback={<OrderSkeleton />}>
        <Order params={props.params} />
      </Suspense>
    </div>
  );
}
