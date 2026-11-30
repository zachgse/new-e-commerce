import "server-only";
import type Stripe from "stripe";
import type { Database } from "@/lib/db/client";
import {
  cancelExpiredStripeOrder,
  markOrderPaidByStripe,
  markOrderPaymentFailedByStripe,
} from "@/features/orders/services/order-service";
import { getProductSlugsForOrder } from "@/features/orders/repositories/order-repository";

export type WebhookOutcome = {
  /** Product slugs whose stock changed (catalog cache must be invalidated). */
  stockSlugs: string[];
  /** Order ids whose data changed (for logging/tests). */
  orderId: string | null;
  note: string;
};

const NOOP = (note: string): WebhookOutcome => ({ stockSlugs: [], orderId: null, note });

function orderRef(session: Stripe.Checkout.Session): { orderId: string; sessionId: string } | null {
  const orderId = session.metadata?.orderId ?? session.client_reference_id;
  // Both must agree when both are present.
  if (!orderId) return null;
  if (session.client_reference_id && session.client_reference_id !== orderId) return null;
  return { orderId, sessionId: session.id };
}

/**
 * Apply a SIGNATURE-VERIFIED Stripe event. Idempotent: Stripe retries and
 * duplicate deliveries are safe. Orders are matched by stripe_session_id AND
 * metadata.orderId. Payment is only ever marked paid here (or by an admin).
 */
export async function processStripeEvent(
  db: Database,
  event: Stripe.Event,
  config: { currency: string },
): Promise<WebhookOutcome> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object;
      // "completed" with a delayed method arrives unpaid; wait for async success.
      if (session.payment_status !== "paid") return NOOP("session not paid yet");
      const ref = orderRef(session);
      if (!ref) return NOOP("no order reference");
      const result = await markOrderPaidByStripe(
        db,
        { ...ref, amountTotalCents: session.amount_total, currency: session.currency },
        config,
      );
      if (result === "amount_mismatch") {
        console.error("[stripe] amount/currency mismatch, order not marked paid", ref);
      }
      return { stockSlugs: [], orderId: ref.orderId, note: result };
    }
    case "checkout.session.async_payment_failed": {
      const ref = orderRef(event.data.object);
      if (!ref) return NOOP("no order reference");
      const changed = await markOrderPaymentFailedByStripe(db, ref);
      return { stockSlugs: [], orderId: ref.orderId, note: changed ? "failed" : "unchanged" };
    }
    case "checkout.session.expired": {
      const ref = orderRef(event.data.object);
      if (!ref) return NOOP("no order reference");
      const result = await cancelExpiredStripeOrder(db, ref);
      const stockSlugs = result?.stockRestored ? await getProductSlugsForOrder(db, ref.orderId) : [];
      return {
        stockSlugs,
        orderId: ref.orderId,
        note: !result ? "skipped" : result.changed ? "cancelled" : "already cancelled",
      };
    }
    default:
      return NOOP(`ignored ${event.type}`);
  }
}
