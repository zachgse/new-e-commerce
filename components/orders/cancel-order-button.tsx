"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import { cancelMyOrderAction } from "@/features/orders/actions";

/** Customer cancel (only rendered when the server says it is allowed). */
export function CancelOrderButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const res = await cancelMyOrderAction({ orderId });
      if (res.ok) toast.success("Your order was cancelled.");
      else toast.error(res.error);
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="outline"
        icon={<Ban aria-hidden className="size-4" />}
        onClick={() => setOpen(true)}
      >
        Cancel order
      </Button>
      <ConfirmDialog
        open={open}
        title="Cancel this order?"
        description="The items return to stock and the order cannot be reopened. If you already paid by card, we will arrange a refund."
        confirmLabel="Cancel order"
        cancelLabel="Keep order"
        confirmIcon={<Ban aria-hidden className="size-4" />}
        loading={pending}
        onCancel={() => setOpen(false)}
        onConfirm={confirm}
      />
    </>
  );
}
