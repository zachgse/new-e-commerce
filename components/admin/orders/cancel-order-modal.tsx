"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { adminCancelOrderAction } from "@/features/orders/actions";
import type { OrderStatus, PaymentStatus } from "@/lib/domain/constants";

const REASON_MAX = 300;

const STALE_MESSAGE = "This order changed since the page loaded. It has been refreshed; please review it and try again.";

/**
 * Confirms an admin cancellation and collects an optional reason. Mount it only
 * while it is wanted; it opens immediately and calls `onClose` when dismissed or
 * after success. The server re-validates and rejects stale state (AUTH-05).
 */
export function CancelOrderModal({
  orderId,
  orderNumber,
  status,
  paymentStatus,
  initialReason = "",
  onClose,
  onCancelled,
}: {
  orderId: string;
  orderNumber: string;
  /** State the admin saw, so a stale screen is rejected by the server. */
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  initialReason?: string;
  onClose: () => void;
  /** Called after a successful cancel, before `onClose`. */
  onCancelled?: () => void;
}) {
  const router = useRouter();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState(initialReason.slice(0, REASON_MAX));
  const [error, setError] = useState<string | null>(null);

  const customerPaid = paymentStatus === "paid" || paymentStatus === "partially_refunded";

  useEffect(() => {
    // The dialog opens after mount, so focus once it is showing.
    const t = setTimeout(() => reasonRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  function requestClose() {
    if (!pending) onClose();
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (reason.trim().length > REASON_MAX) {
      setError("Reason is too long.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await adminCancelOrderAction({
        orderId,
        reason: reason.trim() || undefined,
        expectedStatus: status,
        expectedPaymentStatus: paymentStatus,
      });
      if (res.ok) {
        const stock = res.data.stockRestored ? " Stock was restored." : "";
        const refund = customerPaid ? " A refund is needed: refund the customer, then set payment to Refunded." : "";
        toast.success(`Order ${orderNumber} cancelled.${stock}${refund}`);
        router.refresh();
        onCancelled?.();
        onClose();
        return;
      }
      if (res.code === "CONFLICT") {
        // The refresh may unmount this modal (the row can change), so also toast it.
        setError(STALE_MESSAGE);
        toast.error(STALE_MESSAGE);
        router.refresh();
        return;
      }
      setError(res.fieldErrors?.reason ?? res.error);
    });
  }

  const formId = `cancel-order-${orderId}`;

  return (
    <Modal
      open
      onClose={requestClose}
      title={`Cancel order ${orderNumber}?`}
      description="This cannot be undone: a cancelled order can't be reopened. Reserved stock is returned to the shelves."
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={requestClose}>
            Keep order
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="danger"
            loading={pending}
            icon={<Ban aria-hidden className="size-4" />}
          >
            Cancel order
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error ? (
          <p role="alert" className="rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {customerPaid ? (
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p>
              <strong>The customer has already paid.</strong> This app does not send the refund. After cancelling,
              refund the customer in Maya (or by the original payment method for a cash-on-delivery order), then set
              the payment status to Refunded.
            </p>
          </div>
        ) : null}
        <Textarea
          ref={reasonRef}
          label="Reason (optional)"
          rows={3}
          maxLength={REASON_MAX}
          value={reason}
          disabled={pending}
          hint="The customer sees this reason in their order timeline and in the cancellation email."
          onChange={(e) => setReason(e.target.value)}
        />
      </form>
    </Modal>
  );
}
