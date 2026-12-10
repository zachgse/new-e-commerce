"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import {
  confirmGuestOrderReceivedAction,
  confirmMyOrderReceivedAction,
} from "@/features/orders/actions";

type Props =
  | { orderId: string; guest?: undefined; onConfirmed?: undefined }
  | {
      orderId?: undefined;
      /** Guest lookup: the order number + email the visitor entered. */
      guest: { orderNumber: string; email: string };
      /** Called after success so the lookup result can be reloaded. */
      onConfirmed: () => void | Promise<void>;
    };

/**
 * "I received my order" (D17). Only rendered when the server says the viewer may
 * confirm. Signed-in owners use their session; guests re-send order number + email.
 */
export function ConfirmReceiptButton(props: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      try {
        const res = props.guest
          ? await confirmGuestOrderReceivedAction(props.guest)
          : await confirmMyOrderReceivedAction({ orderId: props.orderId });
        if (res.ok) {
          toast.success("Thanks! Your order is marked as delivered.");
          if (props.guest) await props.onConfirmed();
          else router.refresh();
        } else {
          toast.error(res.error);
          if (props.guest) await props.onConfirmed();
          else router.refresh();
        }
      } catch {
        toast.error("Something went wrong. Please try again.");
      }
      setOpen(false);
    });
  }

  return (
    <>
      <Button icon={<PackageCheck aria-hidden className="size-4" />} onClick={() => setOpen(true)}>
        I received my order
      </Button>
      <ConfirmDialog
        open={open}
        tone="primary"
        title="Did you receive this order?"
        description="Only confirm if the package has arrived. The order will be marked as delivered and this cannot be undone."
        confirmLabel="Yes, I received it"
        cancelLabel="Not yet"
        confirmIcon={<PackageCheck aria-hidden className="size-4" />}
        loading={pending}
        onCancel={() => setOpen(false)}
        onConfirm={confirm}
      />
    </>
  );
}
