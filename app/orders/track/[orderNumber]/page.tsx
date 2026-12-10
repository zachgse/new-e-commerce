import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { OrderDetailView } from "@/components/orders/order-detail-view";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { trackOrderByNumber } from "@/features/orders/services/order-queries";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { clientIpFrom, consumeRateLimit } from "@/lib/rate-limit";

export const metadata: Metadata = { title: "Track your order" };

// Order numbers are sequential, so throttle per client IP against scanning.
const TRACK_WINDOW_MS = 10 * 60 * 1000;
const TRACK_MAX_PER_IP = 20;

type Params = Promise<{ orderNumber: string }>;

async function TrackedOrder({ params }: { params: Params }) {
  const [{ orderNumber }, h] = await Promise.all([params, headers()]);
  // Per-request only: the rate limiter reads the clock (Date.now()).
  await connection();
  if (!consumeRateLimit(`track:ip:${clientIpFrom(h)}`, TRACK_MAX_PER_IP, TRACK_WINDOW_MS)) {
    return (
      <EmptyState
        className="min-h-[40dvh]"
        title="Too many lookups"
        description="Please wait a few minutes and try again."
      />
    );
  }
  let order;
  try {
    order = await trackOrderByNumber(db, { orderNumber: decodeURIComponent(orderNumber) });
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return <OrderDetailView order={order} />;
}

function TrackSkeleton() {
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

export default function TrackOrderPage(props: { params: Params }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8 sm:px-10">
      <div className="mb-4">
        <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Track your order" }]} />
      </div>
      <Suspense fallback={<TrackSkeleton />}>
        <TrackedOrder params={props.params} />
      </Suspense>
    </div>
  );
}
