"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { updateOrderStatusAction } from "@/features/orders/actions";
import { ShipOrderModal } from "./ship-order-modal";
import { ORDER_STATUS_LABEL } from "@/features/orders/labels";
import { ORDER_STATUS_TRANSITIONS, type OrderStatus } from "@/lib/domain/constants";

/**
 * One-click "next status" for a list row. Cancel is intentionally not offered
 * (it keeps its confirm dialog on the detail page). The row's status is sent as
 * `expectedStatus` so a stale row is rejected by the server.
 */
export function OrderRowAction({
  orderId,
  orderNumber,
  status,
}: {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [shipping, setShipping] = useState(false);

  const next = ORDER_STATUS_TRANSITIONS[status].find((s) => s !== "cancelled");
  if (!next) {
    return (
      <span className="text-ink-muted">
        <span aria-hidden>&mdash;</span>
        <span className="sr-only">No further steps</span>
      </span>
    );
  }
  const nextLabel = ORDER_STATUS_LABEL[next].toLowerCase();

  function advance(target: OrderStatus) {
    startTransition(async () => {
      const res = await updateOrderStatusAction({ orderId, status: target, expectedStatus: status });
      if (res.ok) toast.success(`Order ${orderNumber} marked ${ORDER_STATUS_LABEL[target].toLowerCase()}.`);
      else if (res.code === "CONFLICT") toast.error("This order changed since the list loaded; refreshed.");
      else toast.error(res.error);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        size="sm"
        loading={pending}
        disabled={pending}
        icon={<ArrowRight aria-hidden className="size-4" />}
        aria-label={`Mark order ${orderNumber} ${nextLabel}`}
        onClick={() => (next === "shipped" ? setShipping(true) : advance(next))}
      >
        Mark {nextLabel}
      </Button>
      {shipping ? (
        <ShipOrderModal
          orderId={orderId}
          orderNumber={orderNumber}
          expectedStatus={status}
          onClose={() => setShipping(false)}
        />
      ) : null}
    </>
  );
}
