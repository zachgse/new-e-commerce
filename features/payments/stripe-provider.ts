import "server-only";
import Stripe from "stripe";
import { getEnv } from "@/lib/env";
import type {
  CheckoutOrder,
  CheckoutSession,
  CheckoutSessionState,
  PaymentProvider,
} from "./types";

/** Stripe requires expires_at to be at least 30 min ahead; 31 leaves clock/latency slack. */
const SESSION_TTL_SECONDS = 31 * 60;

let client: Stripe | undefined;

/** Stripe is optional at runtime (D4): enabled iff STRIPE_SECRET_KEY is set. */
export function isStripeEnabled(): boolean {
  return Boolean(getEnv().STRIPE_SECRET_KEY);
}

export function getStripe(): Stripe {
  const key = getEnv().STRIPE_SECRET_KEY;
  if (!key) throw new Error("Stripe is not configured");
  return (client ??= new Stripe(key));
}

function appUrl(): string {
  return (getEnv().NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** Stripe only accepts absolute https image URLs. */
function stripeImage(image: string | null): string[] | undefined {
  if (!image) return undefined;
  try {
    const url = new URL(image, appUrl());
    return url.protocol === "https:" ? [url.toString()] : undefined;
  } catch {
    return undefined;
  }
}

export const stripeProvider: PaymentProvider = {
  name: "stripe",

  async createCheckoutSession(order: CheckoutOrder): Promise<CheckoutSession> {
    const env = getEnv();
    const currency = env.STRIPE_CURRENCY.toLowerCase();
    const base = appUrl();

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = order.items.map((i) => ({
      quantity: i.quantity,
      price_data: {
        currency,
        unit_amount: i.unitPriceCents,
        product_data: { name: i.name, images: stripeImage(i.image) },
      },
    }));
    if (order.shippingFeeCents > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency,
          unit_amount: order.shippingFeeCents,
          product_data: { name: "Shipping" },
        },
      });
    }

    const session = await getStripe().checkout.sessions.create(
      {
        mode: "payment",
        line_items: lineItems,
        client_reference_id: order.id,
        customer_email: order.contactEmail,
        metadata: { orderId: order.id, orderNumber: order.orderNumber },
        payment_intent_data: { metadata: { orderId: order.id } },
        expires_at: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
        success_url: `${base}/checkout/success?order=${order.id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/orders/${order.id}`,
      },
      // Same order -> same session if the call is retried.
      { idempotencyKey: `checkout-session-${order.id}` },
    );
    if (!session.url) throw new Error("Stripe did not return a checkout URL");
    return { sessionId: session.id, url: session.url };
  },

  async getCheckoutSession(sessionId: string): Promise<CheckoutSessionState> {
    const session = await getStripe().checkout.sessions.retrieve(sessionId);
    if (session.status === "open" && session.url) return { status: "open", url: session.url };
    return { status: session.status === "complete" ? "complete" : "expired" };
  },

  async expireCheckoutSession(sessionId: string): Promise<void> {
    try {
      await getStripe().checkout.sessions.expire(sessionId);
    } catch (err) {
      // Already expired/completed sessions are fine; never block the caller.
      console.warn("[stripe] could not expire session", sessionId, (err as Error).message);
    }
  },
};
