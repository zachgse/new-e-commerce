"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { resumeMayaPaymentAction } from "@/features/orders/actions";

/**
 * Resume an unpaid Maya order while its checkout is still open. Rendered only
 * when the server says the order is payable; the action re-checks ownership,
 * state and Maya itself, and payment is confirmed only by reconcileMayaPayment.
 */
export function PayNowButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [redirecting, setRedirecting] = useState(false);

  function pay() {
    startTransition(async () => {
      const res = await resumeMayaPaymentAction({ orderId });
      if (res.ok) {
        setRedirecting(true);
        window.location.assign(res.data.url);
        return;
      }
      toast.error(res.error);
      router.refresh();
    });
  }

  return (
    <Button
      loading={pending || redirecting}
      icon={<CreditCard aria-hidden className="size-4" />}
      onClick={pay}
    >
      Pay now
    </Button>
  );
}
