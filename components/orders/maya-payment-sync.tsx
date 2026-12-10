"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Clock, Receipt, TriangleAlert } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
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

type PendingState = "confirming" | "failed" | "stalled";

/**
 * Shown on the success page while the paid checkout has no order yet (an order is
 * created only after Maya confirms the payment). Asks the server to finalize the
 * reference with Maya every few seconds; when the order exists the page is
 * refreshed (or moved to the order that already holds this payment). Maya saying
 * the payment failed or expired ends in a calm "nothing was charged" message.
 */
export function MayaPaymentPending({
  reference,
  intervalMs = 3000,
  maxTries = 20,
}: {
  reference: string;
  intervalMs?: number;
  maxTries?: number;
}) {
  const router = useRouter();
  const [state, setState] = useState<PendingState>("confirming");

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let tries = 0;

    async function run() {
      tries += 1;
      let next: PendingState = "confirming";
      try {
        const res = await syncMayaPaymentAction({ orderId: reference });
        if (cancelled) return;
        if (res.ok) {
          if (res.data.exists) {
            if (res.data.orderId !== reference) {
              router.replace(`/checkout/success?order=${res.data.orderId}`);
            } else {
              router.refresh();
            }
            return;
          }
          if (res.data.outcome === "failed" || res.data.outcome === "expired") {
            setState("failed");
            return;
          }
          if (res.data.outcome === "invalid" || res.data.outcome === "amount_mismatch") {
            // Paid but not verifiable: retrying cannot help; show the reference for support.
            setState("stalled");
            return;
          }
        } else if (res.code === "NOT_FOUND" || res.code === "UNAUTHORIZED") {
          next = "stalled";
        }
      } catch {
        // Transient failure: the next tick (or the webhook) will retry.
      }
      if (cancelled) return;
      if (next === "stalled" || tries >= maxTries) {
        setState("stalled");
        return;
      }
      timer = window.setTimeout(run, intervalMs);
    }
    void run();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [reference, router, intervalMs, maxTries]);

  if (state === "failed") {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <TriangleAlert aria-hidden className="size-16 text-brand" strokeWidth={1.5} />
        <h1 className="text-3xl font-bold" role="status">
          Payment was not completed
        </h1>
        <p className="text-ink-muted">Nothing was charged. You can try again or choose cash on delivery.</p>
        <Link href="/checkout" className={buttonClasses()}>
          <ArrowLeft aria-hidden className="size-4" />
          Back to checkout
        </Link>
      </div>
    );
  }
  if (state === "stalled") {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <Clock aria-hidden className="size-16 text-brand" strokeWidth={1.5} />
        <h1 className="text-3xl font-bold" role="status">
          We could not confirm your payment yet
        </h1>
        <p className="text-ink-muted">
          If you were charged, your order will appear under My orders shortly. If nothing
          appears, please contact us and quote this reference.
        </p>
        <p className="text-sm">
          Payment reference: <span className="font-mono break-all">{reference}</span>
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/orders" className={buttonClasses()}>
            <Receipt aria-hidden className="size-4" />
            My orders
          </Link>
          <Link href="/checkout" className={buttonClasses({ variant: "outline" })}>
            <ArrowLeft aria-hidden className="size-4" />
            Back to checkout
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-4 text-center" aria-live="polite">
      <Spinner className="size-12 text-brand" label="Confirming your payment" />
      <h1 className="text-3xl font-bold" role="status">
        Confirming your payment...
      </h1>
      <p className="text-ink-muted">
        We are waiting for Maya to confirm your payment. This page updates automatically.
      </p>
    </div>
  );
}
