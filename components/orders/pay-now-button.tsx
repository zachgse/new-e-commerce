"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { resumeStripePaymentAction } from "@/features/orders/actions";

/**
 * Resume an unpaid card order while its Stripe Checkout session is still open.
 * Rendered only when the server says the order is payable; the action
 * re-checks ownership and state, and payment is confirmed by the webhook.
 */
export function PayNowButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [redirecting, setRedirecting] = useState(false);

  function pay() {
    startTransition(async () => {
      const res = await resumeStripePaymentAction({ orderId });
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
