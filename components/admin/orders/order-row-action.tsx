"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { updateOrderStatusAction } from "@/features/orders/actions";
import { CancelOrderModal } from "./cancel-order-modal";
import { ShipOrderModal } from "./ship-order-modal";
import { ORDER_STATUS_LABEL } from "@/features/orders/labels";
import {
  ORDER_STATUS_TRANSITIONS,
  type OrderStatus,
  type PaymentStatus,
} from "@/lib/domain/constants";

/**
 * Row actions for the list: a one-click "next status" plus a secondary Cancel
 * (confirmed in a modal that warns when the customer has paid). The row's
 * status is sent as `expectedStatus` so a stale row is rejected by the server.
 */
export function OrderRowAction({
  orderId,
  orderNumber,
  status,
  paymentStatus,
}: {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [shipping, setShipping] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const next = ORDER_STATUS_TRANSITIONS[status].find((s) => s !== "cancelled");
  const canCancel = ORDER_STATUS_TRANSITIONS[status].includes("cancelled");
  if (!next && !canCancel) {
    return (
      <span className="text-ink-muted">
        <span aria-hidden>&mdash;</span>
        <span className="sr-only">No further steps</span>
      </span>
    );
  }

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
      <div className="flex items-center gap-2">
        {next ? (
          <Button
            size="sm"
            loading={pending}
            disabled={pending}
            icon={<ArrowRight aria-hidden className="size-4" />}
            aria-label={`Mark order ${orderNumber} ${ORDER_STATUS_LABEL[next].toLowerCase()}`}
            onClick={() => (next === "shipped" ? setShipping(true) : advance(next))}
          >
            Mark {ORDER_STATUS_LABEL[next].toLowerCase()}
          </Button>
        ) : null}
        {canCancel ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            icon={<Ban aria-hidden className="size-4" />}
            aria-label={`Cancel order ${orderNumber}`}
            onClick={() => setCancelling(true)}
          >
            Cancel
          </Button>
        ) : null}
      </div>
      {shipping ? (
        <ShipOrderModal
          orderId={orderId}
          orderNumber={orderNumber}
          expectedStatus={status}
          onClose={() => setShipping(false)}
        />
      ) : null}
      {cancelling ? (
        <CancelOrderModal
          orderId={orderId}
          orderNumber={orderNumber}
          status={status}
          paymentStatus={paymentStatus}
          onClose={() => setCancelling(false)}
        />
      ) : null}
    </>
  );
}
