"use server";

// Thin server actions: authenticate -> validate -> call service -> invalidate.
// All business rules live in services/order-service.ts (AUTH-05, ORD-13).
import { revalidatePath, updateTag } from "next/cache";
import { headers } from "next/headers";
import { requireAdmin, requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { toCents } from "@/lib/domain/money";
import { ConflictError, RateLimitedError, ValidationError } from "@/lib/errors";
import { clientIpFrom, consumeRateLimit } from "@/lib/rate-limit";
import { runAction, parseInput } from "@/lib/actions/run-action";
import type { ActionResult } from "@/lib/actions/result";
import { getEnv } from "@/lib/env";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { getPaymentProvider } from "@/features/payments";
import {
  cancelOrderSchema,
  createOrderSchema,
  guestLookupSchema,
  quoteCartSchema,
  resumePaymentSchema,
  updateOrderStatusSchema,
  updatePaymentStatusSchema,
} from "./schemas";
import {
  getItemsForOrder,
  getOrderById,
  getProductSlugsForOrder,
  setStripeSessionId,
} from "./repositories/order-repository";
import {
  cancelOrder,
  createOrder,
  updateOrderStatus,
  updatePaymentStatus,
} from "./services/order-service";
import { getPayableStripeOrder, lookupGuestOrder, quoteCart } from "./services/order-queries";
import type {
  CancelOrderResult,
  CartQuote,
  OrderDetailDto,
  PlaceOrderActionResult,
  ResumePaymentResult,
} from "./types";

const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const LOOKUP_MAX_PER_IP = 10;
const LOOKUP_MAX_PER_ORDER = 5;

/** Stock changed: expire catalog caches so the storefront shows real stock. */
async function invalidateStockCaches(orderId: string): Promise<void> {
  const slugs = await getProductSlugsForOrder(db, orderId);
  updateTag(productsTag);
  updateTag(categoriesTag);
  for (const slug of slugs) updateTag(productTag(slug));
}

function invalidateOrderPages(orderId: string): void {
  revalidatePath("/orders");
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
}

/** After a cancel: stop a still-open Stripe session so it can't be paid later. */
async function afterCancel(orderId: string, result: { changed: boolean; stockRestored: boolean }) {
  if (result.stockRestored) await invalidateStockCaches(orderId);
  if (result.changed) {
    const order = await getOrderById(db, orderId);
    if (order?.paymentMethod === "stripe" && order.paymentStatus === "unpaid" && order.stripeSessionId) {
      await getPaymentProvider()?.expireCheckoutSession(order.stripeSessionId);
    }
  }
  invalidateOrderPages(orderId);
}

// ------------------------------------------------------------------ customer

/**
 * Place an order. Allowed for guests (anonymous session, D11). For Stripe the
 * result carries `redirectUrl`; the order stays unpaid until the webhook runs.
 */
export async function placeOrderAction(
  input: unknown,
): Promise<ActionResult<PlaceOrderActionResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const parsed = parseInput(createOrderSchema, input);

    const provider = parsed.paymentMethod === "stripe" ? getPaymentProvider() : null;
    if (parsed.paymentMethod === "stripe" && !provider) {
      throw new ValidationError("Card payment is not available right now.", {
        paymentMethod: "Card payment is not available right now.",
      });
    }

    const result = await createOrder(db, user, parsed, {
      shippingFeeCents: toCents(getEnv().SHIPPING_FLAT_FEE),
    });
    await invalidateStockCaches(result.orderId);
    invalidateOrderPages(result.orderId);

    if (!provider) return result;

    const order = await getOrderById(db, result.orderId);
    if (!order || order.status !== "pending" || order.paymentStatus !== "unpaid") {
      return result; // retry of an order that is already paid/cancelled
    }

    let sessionId: string | undefined;
    try {
      const items = await getItemsForOrder(db, order.id);
      const session = await provider.createCheckoutSession({
        id: order.id,
        orderNumber: order.orderNumber,
        contactEmail: order.contactEmail,
        shippingFeeCents: toCents(order.shippingFee),
        items: items.map((i) => ({
          name: i.productName,
          image: i.productImage,
          unitPriceCents: toCents(i.unitPrice),
          quantity: i.quantity,
        })),
      });
      sessionId = session.sessionId;
      await setStripeSessionId(db, order.id, session.sessionId);
      return { ...result, redirectUrl: session.url };
    } catch (err) {
      // Never leave an unpayable Stripe order holding stock: cancel + restock.
      console.error("[checkout] could not start Stripe session", err);
      if (sessionId) await provider.expireCheckoutSession(sessionId);
      const cancelled = await cancelOrder(
        db,
        { id: null, role: "system" },
        order.id,
        { reason: "Cancelled automatically (payment could not be started)." },
      );
      await afterCancel(order.id, cancelled);
      throw new ConflictError(
        "We could not start the card payment. Nothing was charged. Please try again or choose cash on delivery.",
      );
    }
  });
}

export async function cancelMyOrderAction(
  input: unknown,
): Promise<ActionResult<CancelOrderResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId, reason } = parseInput(cancelOrderSchema, input);
    const result = await cancelOrder(db, user, orderId, { reason });
    await afterCancel(orderId, result);
    return result;
  });
}

/**
 * Order lookup by order number + contact email (guests on another device, D11).
 * Requires no session; both values must match, and failures are generic.
 */
export async function lookupOrderAction(input: unknown): Promise<ActionResult<OrderDetailDto>> {
  return runAction(async () => {
    // Rate limited per client IP and per order number (guards brute-forcing emails).
    const ip = clientIpFrom(await headers());
    if (!consumeRateLimit(`lookup:ip:${ip}`, LOOKUP_MAX_PER_IP, LOOKUP_WINDOW_MS)) {
      throw new RateLimitedError();
    }
    const parsed = parseInput(guestLookupSchema, input);
    if (!consumeRateLimit(`lookup:order:${parsed.orderNumber}`, LOOKUP_MAX_PER_ORDER, LOOKUP_WINDOW_MS)) {
      throw new RateLimitedError();
    }
    return lookupGuestOrder(db, parsed);
  });
}

/**
 * Live price/stock for the checkout review. Public read of active-product data
 * only; it never creates anything, and order totals stay server-computed (ORD-13).
 */
export async function quoteCartAction(input: unknown): Promise<ActionResult<CartQuote>> {
  return runAction(async () => quoteCart(db, parseInput(quoteCartSchema, input)));
}

/**
 * "Pay now": return the URL of the order's still-open Stripe Checkout session.
 * The order is never marked paid here; only the verified webhook does that.
 */
export async function resumeStripePaymentAction(
  input: unknown,
): Promise<ActionResult<ResumePaymentResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId } = parseInput(resumePaymentSchema, input);
    const provider = getPaymentProvider();
    if (!provider) throw new ValidationError("Card payment is not available right now.");
    const { sessionId } = await getPayableStripeOrder(db, user.id, orderId);
    const session = await provider.getCheckoutSession(sessionId);
    if (session.status === "open") return { url: session.url };
    throw new ConflictError(
      session.status === "complete"
        ? "Your payment is being confirmed. Please refresh this page in a moment."
        : "This payment session has expired and the order will be cancelled. Please place a new order.",
    );
  });
}

// --------------------------------------------------------------------- admin

export async function adminCancelOrderAction(
  input: unknown,
): Promise<ActionResult<CancelOrderResult>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    const { orderId, reason } = parseInput(cancelOrderSchema, input);
    const result = await cancelOrder(db, admin, orderId, { reason });
    await afterCancel(orderId, result);
    return result;
  });
}

export async function updateOrderStatusAction(
  input: unknown,
): Promise<ActionResult<{ orderId: string; status: string }>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    const { orderId, status, note } = parseInput(updateOrderStatusSchema, input);
    const result = await updateOrderStatus(db, admin, orderId, status, note);
    if (status === "cancelled") await afterCancel(orderId, result);
    else invalidateOrderPages(orderId);
    return { orderId, status: result.status };
  });
}

export async function updatePaymentStatusAction(
  input: unknown,
): Promise<ActionResult<{ orderId: string; paymentStatus: string }>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    const { orderId, paymentStatus } = parseInput(updatePaymentStatusSchema, input);
    const result = await updatePaymentStatus(db, admin, orderId, paymentStatus);
    invalidateOrderPages(orderId);
    return { orderId, paymentStatus: result.paymentStatus };
  });
}
