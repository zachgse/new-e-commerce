import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { LoginLink } from "@/components/auth/login-link";
import { notFound } from "next/navigation";
import { CircleCheck, Clock, Receipt, ShoppingBag, TriangleAlert } from "lucide-react";
import { MayaPaymentPending, MayaPaymentSync } from "@/components/orders/maya-payment-sync";
import { buttonClasses } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ClearAttemptKeyOnMount, ClearCartOnMount } from "@/components/checkout/clear-cart-on-mount";
import { PAYMENT_METHOD_LABEL } from "@/features/orders/labels";
import { getOrderDetail } from "@/features/orders/services/order-queries";
import { requireUserPage } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { formatPHP } from "@/lib/utils/format";
import { isUuid } from "@/lib/utils/uuid";

export const metadata: Metadata = { title: "Order confirmed" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Confirmation({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const orderId = Array.isArray(sp.order) ? sp.order[0] : sp.order;
  if (!orderId || !isUuid(orderId)) notFound();
  const user = await requireUserPage(`/checkout/success?order=${encodeURIComponent(orderId)}`);

  let order;
  try {
    order = await getOrderDetail(db, user, orderId);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    // Maya orders are created only after the payment is confirmed, so the reference
    // in the URL may not have an order yet. Ask Maya (via the server) until it does.
    // A reference that is not this customer's never gets past the sync action.
    return <MayaPaymentPending reference={orderId} />;
  }

  // The browser landing here proves nothing about payment. Only a server-to-Maya
  // fetch (finalizeMayaCheckout via <MayaPaymentPending/>, or the webhook) or an
  // admin sets payment_status = paid; we just display it.
  const isMaya = order.paymentMethod === "maya";
  const processing = isMaya && order.paymentStatus === "unpaid" && order.status !== "cancelled";
  const paymentFailed = isMaya && order.paymentStatus === "failed";

  let heading = "Thank you! Your order is placed.";
  let body = "We have received your order and will start preparing it soon.";
  if (order.paymentMethod === "cod") body += " Pay in cash on delivery.";
  let Icon = CircleCheck;
  if (order.status === "cancelled" && isMaya && order.paymentStatus === "paid") {
    heading = "Payment received, but your items sold out";
    body =
      "Some items sold out while you were paying, so your order was cancelled. Your payment was received and a refund will be arranged.";
    Icon = TriangleAlert;
  } else if (order.status === "cancelled") {
    heading = "This order was cancelled.";
    body = "The items were returned to stock. If you already paid, a refund will be arranged.";
    Icon = TriangleAlert;
  } else if (processing) {
    heading = "Payment processing";
    body = "We are waiting for Maya to confirm your payment. This page updates automatically.";
    Icon = Clock;
  } else if (paymentFailed) {
    heading = "Your payment did not go through";
    body = "The payment was not completed. Please contact us or place a new order.";
    Icon = TriangleAlert;
  } else if (isMaya && order.paymentStatus === "paid") {
    body = "Your payment was received. We will start preparing your order soon.";
  }

  const productIds = order.items
    .map((i) => i.productId)
    .filter((id): id is string => !!id);

  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 text-center">
      {order.status !== "cancelled" ? <ClearCartOnMount productIds={productIds} /> : null}
      {order.status === "cancelled" && order.paymentStatus === "paid" ? <ClearAttemptKeyOnMount /> : null}
      {processing && order.status === "pending" ? <MayaPaymentSync orderId={order.id} /> : null}
      <Icon aria-hidden className="size-16 text-brand" strokeWidth={1.5} />
      <h1 className="text-3xl font-bold" role="status">
        {heading}
      </h1>
      <p className="text-ink-muted">{body}</p>
      <dl className="mt-2 grid w-full grid-cols-2 gap-y-2 rounded-md border border-line p-4 text-left text-sm">
        <dt className="text-ink-muted">Order number</dt>
        <dd className="text-right font-semibold">{order.orderNumber}</dd>
        <dt className="text-ink-muted">Total</dt>
        <dd className="text-right font-semibold">{formatPHP(order.totalCents)}</dd>
        <dt className="text-ink-muted">Payment</dt>
        <dd className="text-right">{PAYMENT_METHOD_LABEL[order.paymentMethod]}</dd>
        <dt className="text-ink-muted">Confirmation sent to</dt>
        <dd className="text-right break-all">{order.contactEmail}</dd>
      </dl>
      {user.isAnonymous ? (
        <p className="text-sm text-ink-muted">
          Keep your order number to track this order, or{" "}
          <LoginLink next={`/orders/${order.id}`} className="cursor-pointer underline hover:text-brand">
            sign in with Google or Facebook
          </LoginLink>
          .
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Link href={`/orders/${order.id}`} className={buttonClasses()}>
          <Receipt aria-hidden className="size-4" />
          View order
        </Link>
        <Link href="/products" className={buttonClasses({ variant: "outline" })}>
          <ShoppingBag aria-hidden className="size-4" />
          Continue shopping
        </Link>
      </div>
    </div>
  );
}

function ConfirmationSkeleton() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4" aria-hidden>
      <Skeleton className="size-16 rounded-full" />
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

export default function CheckoutSuccessPage(props: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-12 sm:px-10">
      <Suspense fallback={<ConfirmationSkeleton />}>
        <Confirmation searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
