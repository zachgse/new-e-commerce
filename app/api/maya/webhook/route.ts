import { revalidatePath, revalidateTag } from "next/cache";
import { db } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { clientIpFrom, createRateLimiter } from "@/lib/rate-limit";
import { isUuid } from "@/lib/utils/uuid";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { getProductSlugsForOrder } from "@/features/orders/repositories/order-repository";
import { finalizeMayaCheckout } from "@/features/orders/services/maya-checkout";
import { getPaymentProvider } from "@/features/payments";

// Maya webhook (D4). Maya does NOT sign webhooks, so the body is untrusted: it is
// used ONLY to find which reference (future order id) to look at. finalizeMayaCheckout
// then re-fetches the real payment state from Maya with the secret key, which makes a
// forged or replayed call harmless (worst case: one extra Maya lookup). A paid
// checkout becomes an order here (signed metadata verified); legacy unpaid orders are
// reconciled as before. Optional IP allowlist
// via MAYA_WEBHOOK_ALLOWED_IPS. 2xx for anything ignorable; 500 on processing
// errors so Maya retries (the reconcile is idempotent). recheckSettled makes a webhook
// for an already-paid order re-ask Maya so a second (duplicate) payment gets flagged.
// NOTE: the IP allowlist relies on x-forwarded-for (clientIpFrom), which is only
// trustworthy behind a proxy that sets it. It is best-effort, and that is
// acceptable because payment state is always re-fetched from Maya.

const limiter = createRateLimiter();
const RATE_LIMIT = 300;
const RATE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 64 * 1024;
const PAYMENT_ID_RE = /^[\w-]{1,100}$/;

const ok = (note: string) => Response.json({ received: true, note });

function allowedIps(): string[] {
  return (getEnv().MAYA_WEBHOOK_ALLOWED_IPS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function POST(request: Request): Promise<Response> {
  const provider = getPaymentProvider();
  if (!provider) return new Response("Not found", { status: 404 });

  const ip = clientIpFrom(request.headers);
  const allow = allowedIps();
  if (allow.length > 0 && !allow.includes(ip)) return new Response("Forbidden", { status: 403 });
  if (!limiter.consume(`maya-webhook:${ip}`, RATE_LIMIT, RATE_WINDOW_MS)) {
    return new Response("Too many requests", { status: 429 });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const payload = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  try {
    // Untrusted: only an order reference comes out of the body.
    let reference: unknown = payload.requestReferenceNumber;
    if (!isUuid(reference) && typeof payload.id === "string" && PAYMENT_ID_RE.test(payload.id)) {
      reference = await provider.getPaymentReference(payload.id);
    }
    if (!isUuid(reference)) return ok("no order reference");

    const result = await finalizeMayaCheckout(db, reference, provider, { recheckSettled: true });
    if (result.stockRestored || result.stockDeducted) {
      const slugs = await getProductSlugsForOrder(db, result.orderId ?? reference);
      // Route handlers can't use updateTag; expire immediately instead.
      for (const tag of [productsTag, categoriesTag, ...slugs.map(productTag)]) {
        revalidateTag(tag, { expire: 0 });
      }
    }
    if (result.changed) {
      // Same pages as invalidateOrderPages (that module's updateTag is action-only).
      revalidatePath("/orders");
      revalidatePath(`/orders/${result.orderId ?? reference}`);
      revalidatePath("/admin/orders");
      revalidatePath("/admin");
    }
    return ok(result.outcome);
  } catch (err) {
    // 500 makes Maya retry; finalizeMayaCheckout is idempotent.
    console.error("[maya webhook] processing failed", err);
    return new Response("Webhook handler error", { status: 500 });
  }
}
