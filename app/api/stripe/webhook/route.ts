import { revalidateTag } from "next/cache";
import { db } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { getStripe, isStripeEnabled } from "@/features/payments/stripe-provider";
import { processStripeEvent } from "@/features/payments/webhook";

// Stripe webhook (D4). Reads the RAW body (signature is computed over the exact
// bytes), verifies it, then applies the event idempotently. Never trusts the
// browser: this and admin actions are the only ways an order becomes paid.
export async function POST(request: Request): Promise<Response> {
  if (!isStripeEnabled()) return new Response("Not found", { status: 404 });
  const env = getEnv();
  if (!env.STRIPE_WEBHOOK_SECRET) return new Response("Webhook not configured", { status: 501 });

  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  const rawBody = await request.text();
  let event;
  try {
    event = getStripe().webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }

  try {
    const outcome = await processStripeEvent(db, event, { currency: env.STRIPE_CURRENCY });
    if (outcome.stockSlugs.length > 0) {
      // Route handlers can't use updateTag; expire immediately instead.
      for (const tag of [productsTag, categoriesTag, ...outcome.stockSlugs.map(productTag)]) {
        revalidateTag(tag, { expire: 0 });
      }
    }
    return Response.json({ received: true, note: outcome.note });
  } catch (err) {
    // 500 makes Stripe retry; the handler is idempotent.
    console.error("[stripe webhook] processing failed", event.type, err);
    return new Response("Webhook handler error", { status: 500 });
  }
}
