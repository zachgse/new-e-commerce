"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { updateOrderStatusAction } from "@/features/orders/actions";
import { COURIER_LABEL } from "@/features/orders/labels";
import { trackingNumberSchema } from "@/features/orders/schemas";
import { COURIERS, type Courier, type OrderStatus } from "@/lib/domain/constants";

const NOTE_MAX = 300;

/**
 * Collects the courier and tracking number required to mark an order shipped
 * (D16). Mount it only while it is wanted; it opens immediately and calls
 * `onClose` when dismissed or after a successful save. The server re-validates.
 */
export function ShipOrderModal({
  orderId,
  orderNumber,
  expectedStatus,
  initialNote = "",
  onClose,
  onShipped,
}: {
  orderId: string;
  orderNumber: string;
  /** Status the admin saw, so a stale screen is rejected by the server. */
  expectedStatus?: OrderStatus;
  initialNote?: string;
  onClose: () => void;
  /** Called after a successful save, before `onClose`. */
  onShipped?: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const trackingRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [courier, setCourier] = useState<Courier>(COURIERS[0]);
  const [trackingNumber, setTrackingNumber] = useState("");
  const [note, setNote] = useState(initialNote.slice(0, NOTE_MAX));
  const [errors, setErrors] = useState<{ tracking?: string; note?: string; form?: string }>({});

  useEffect(() => {
    // The dialog opens after mount, so focus once it is showing.
    const t = setTimeout(() => trackingRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  function requestClose() {
    if (!pending) onClose();
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = trackingNumberSchema.safeParse(trackingNumber);
    if (!parsed.success) {
      setErrors({ tracking: parsed.error.issues[0]?.message });
      trackingRef.current?.focus();
      return;
    }
    if (note.trim().length > NOTE_MAX) {
      setErrors({ note: "Note is too long." });
      return;
    }
    setErrors({});
    startTransition(async () => {
      const res = await updateOrderStatusAction({
        orderId,
        status: "shipped",
        expectedStatus,
        shipment: { courier, trackingNumber: parsed.data },
        note: note.trim() || undefined,
      });
      if (res.ok) {
        toast.success(`Order ${orderNumber} marked shipped.`);
        router.refresh();
        onShipped?.();
        onClose();
        return;
      }
      const fe = res.fieldErrors ?? {};
      setErrors({
        tracking: fe["shipment.trackingNumber"] ?? fe["shipment.courier"],
        note: fe.note,
        form: res.code === "CONFLICT" ? res.error : fe["shipment.trackingNumber"] ? undefined : res.error,
      });
      if (res.code === "CONFLICT") router.refresh();
      else if (fe["shipment.trackingNumber"]) trackingRef.current?.focus();
    });
  }

  return (
    <Modal
      open
      onClose={requestClose}
      title={`Ship order ${orderNumber}`}
      description="Enter the courier tracking number. Customers see it on their order page."
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={requestClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={pending} icon={<Truck aria-hidden className="size-4" />}>
            Mark shipped
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4">
        {errors.form ? (
          <p role="alert" className="rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
            {errors.form}
          </p>
        ) : null}
        <Select
          label="Courier"
          value={courier}
          disabled={pending}
          onChange={(e) => setCourier(e.target.value as Courier)}
        >
          {COURIERS.map((c) => (
            <option key={c} value={c}>
              {COURIER_LABEL[c]}
            </option>
          ))}
        </Select>
        <Input
          ref={trackingRef}
          label="Tracking number"
          required
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={30}
          value={trackingNumber}
          disabled={pending}
          error={errors.tracking}
          hint="Letters, numbers and hyphens, 6 to 30 characters."
          className="font-mono uppercase"
          onChange={(e) => setTrackingNumber(e.target.value)}
        />
        <Textarea
          label="Note (optional)"
          rows={2}
          maxLength={NOTE_MAX}
          value={note}
          disabled={pending}
          error={errors.note}
          hint="Shown in the status timeline."
          onChange={(e) => setNote(e.target.value)}
        />
      </form>
    </Modal>
  );
}
