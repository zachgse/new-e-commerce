"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, CreditCard, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import {
  adminCancelOrderAction,
  updateOrderStatusAction,
  updatePaymentStatusAction,
} from "@/features/orders/actions";
import { ShipOrderModal } from "./ship-order-modal";
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from "@/features/orders/labels";
import { PAYMENT_STATUS_TRANSITIONS } from "@/features/orders/payment-transitions";
import {
  ORDER_STATUS_TRANSITIONS,
  type OrderStatus,
  type PaymentStatus,
} from "@/lib/domain/constants";

/**
 * Admin controls: only the allowed next statuses are offered (the server
 * enforces the same tables, AUTH-05). `cancelled` has its own confirmed path.
 */
export function OrderAdminControls({
  orderId,
  orderNumber,
  status,
  paymentStatus,
}: {
  orderId: string;
  /** Shown in the ship dialog title. */
  orderNumber?: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}) {
  const router = useRouter();
  const noteId = useId();
  const [pending, startTransition] = useTransition();
  const [nextStatus, setNextStatus] = useState("");
  const [nextPayment, setNextPayment] = useState("");
  const [note, setNote] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [shipping, setShipping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nextStatuses = ORDER_STATUS_TRANSITIONS[status].filter((s) => s !== "cancelled");
  const canCancel = ORDER_STATUS_TRANSITIONS[status].includes("cancelled");
  const nextPayments = PAYMENT_STATUS_TRANSITIONS[paymentStatus];

  function done(message: string) {
    toast.success(message);
    setNextStatus("");
    setNextPayment("");
    setNote("");
    setError(null);
    router.refresh();
  }

  function fail(message: string) {
    setError(message);
    toast.error(message);
    // The order may have changed under us (webhook, another admin): resync.
    router.refresh();
  }

  function changeStatus() {
    if (!nextStatus) return;
    // Shipping needs a courier and tracking number (D16): collect them in a dialog.
    if (nextStatus === "shipped") {
      setShipping(true);
      return;
    }
    startTransition(async () => {
      const res = await updateOrderStatusAction({
        orderId,
        status: nextStatus,
        note: note.trim() || undefined,
      });
      if (res.ok) done(`Order marked ${ORDER_STATUS_LABEL[nextStatus as OrderStatus].toLowerCase()}.`);
      else fail(res.error);
    });
  }

  function changePayment() {
    if (!nextPayment) return;
    startTransition(async () => {
      const res = await updatePaymentStatusAction({ orderId, paymentStatus: nextPayment });
      if (res.ok) done(`Payment marked ${PAYMENT_STATUS_LABEL[nextPayment as PaymentStatus].toLowerCase()}.`);
      else fail(res.error);
    });
  }

  function cancel() {
    startTransition(async () => {
      const res = await adminCancelOrderAction({ orderId, reason: note.trim() || undefined });
      setConfirmCancel(false);
      if (!res.ok) return fail(res.error);
      done(res.data.stockRestored ? "Order cancelled and stock restored." : "Order cancelled.");
    });
  }

  return (
    <section aria-labelledby={`${noteId}-h`} className="rounded-md border border-line p-4 sm:p-5">
      <h2 id={`${noteId}-h`} className="mb-3 text-base font-semibold">
        Manage order
      </h2>
      {error ? (
        <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="grid gap-5 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <Select
            label="Order status"
            value={nextStatus}
            disabled={pending || nextStatuses.length === 0}
            onChange={(e) => setNextStatus(e.target.value)}
            hint={
              nextStatuses.length === 0 && !canCancel
                ? "This order is final; its status can no longer change."
                : `Current: ${ORDER_STATUS_LABEL[status]}`
            }
          >
            <option value="">{nextStatuses.length === 0 ? "No further steps" : "Change to..."}</option>
            {nextStatuses.map((s) => (
              <option key={s} value={s}>
                {ORDER_STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
          <Textarea
            id={noteId}
            label="Note (optional)"
            rows={2}
            maxLength={300}
            value={note}
            disabled={pending || (nextStatuses.length === 0 && !canCancel)}
            onChange={(e) => setNote(e.target.value)}
            hint="Shown in the status timeline. Also used as the cancellation reason."
          />
          <div className="flex flex-wrap gap-2">
            <Button
              loading={pending && Boolean(nextStatus)}
              disabled={pending || !nextStatus}
              icon={<RefreshCw aria-hidden className="size-4" />}
              onClick={changeStatus}
            >
              Update status
            </Button>
            {canCancel ? (
              <Button
                variant="outline"
                disabled={pending}
                icon={<Ban aria-hidden className="size-4" />}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel order
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <Select
            label="Payment status"
            value={nextPayment}
            disabled={pending || nextPayments.length === 0}
            onChange={(e) => setNextPayment(e.target.value)}
            hint={
              nextPayments.length === 0
                ? "Payment is final; it can no longer change."
                : `Current: ${PAYMENT_STATUS_LABEL[paymentStatus]}`
            }
          >
            <option value="">{nextPayments.length === 0 ? "No further steps" : "Change to..."}</option>
            {nextPayments.map((s) => (
              <option key={s} value={s}>
                {PAYMENT_STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
          <div>
            <Button
              loading={pending && Boolean(nextPayment)}
              disabled={pending || !nextPayment}
              icon={<CreditCard aria-hidden className="size-4" />}
              onClick={changePayment}
            >
              Update payment
            </Button>
          </div>
        </div>
      </div>

      {shipping ? (
        <ShipOrderModal
          orderId={orderId}
          orderNumber={orderNumber ?? ""}
          expectedStatus={status}
          initialNote={note}
          onClose={() => setShipping(false)}
          onShipped={() => {
            setNextStatus("");
            setNote("");
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this order?"
        description="The order is cancelled for good and cannot be reopened. Reserved stock is returned to the shelves once, even if you retry. Refund any card payment separately."
        confirmLabel="Cancel order"
        cancelLabel="Keep order"
        confirmIcon={<Ban aria-hidden className="size-4" />}
        loading={pending}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={cancel}
      />
    </section>
  );
}
