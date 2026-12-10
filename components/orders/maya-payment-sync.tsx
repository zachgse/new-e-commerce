"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { syncMayaPaymentAction } from "@/features/orders/actions";

/**
 * Return-path reconciliation for an unpaid Maya order. Webhooks can't reach
 * localhost and can arrive late, so on mount (and then every `intervalMs`, up to
 * `maxTries` runs in total) this asks the server to re-check the payment with
 * Maya. The browser being here proves nothing: the server decides from Maya's
 * answer, and the page is refreshed only when something changed.
 * Stops once the payment is settled or the order is no longer pending.
 */
export function MayaPaymentSync({
  orderId,
  intervalMs = 5000,
  maxTries = 12,
}: {
  orderId: string;
  intervalMs?: number;
  maxTries?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let tries = 0;

    async function run() {
      tries += 1;
      let keepGoing = true;
      try {
        const res = await syncMayaPaymentAction({ orderId });
        if (cancelled) return;
        if (res.ok) {
          if (res.data.changed) router.refresh();
          keepGoing = res.data.paymentStatus === "unpaid" && res.data.orderStatus === "pending";
        }
      } catch {
        // Transient failure: the next tick (or the webhook) will retry.
      }
      if (!cancelled && keepGoing && tries < maxTries) {
        timer = window.setTimeout(run, intervalMs);
      }
    }
    void run();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [orderId, router, intervalMs, maxTries]);
  return null;
}
