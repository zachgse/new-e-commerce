"use server";

// Thin server actions: authenticate -> validate -> call service -> invalidate.
// All business rules live in services/order-service.ts (AUTH-05, ORD-13).
import { headers } from "next/headers";
import { requireAdmin, requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { toCents } from "@/lib/domain/money";
import { ConflictError, NotFoundError, RateLimitedError, ValidationError } from "@/lib/errors";
import { clientIpFrom, consumeRateLimit } from "@/lib/rate-limit";
import { runAction, parseInput } from "@/lib/actions/run-action";
import type { ActionResult } from "@/lib/actions/result";
import { getEnv } from "@/lib/env";
import { getPaymentProvider } from "@/features/payments";
import {
  cancelOrderSchema,
  createOrderSchema,
  guestLookupSchema,
  orderIdSchema,
  quoteCartSchema,
  resumePaymentSchema,
  updateOrderStatusSchema,
  updatePaymentStatusSchema,
} from "./schemas";
import { afterCancel, invalidateOrderPages, invalidateStockCaches } from "./after-write";
import { getItemsForOrder, getOrderById, setMayaCheckout } from "./repositories/order-repository";
import {
  cancelOrder,
  createOrder,
  reconcileMayaPayment,
  updateOrderStatus,
  updatePaymentStatus,
} from "./services/order-service";
import { getPayableMayaOrder, lookupGuestOrder, quoteCart } from "./services/order-queries";
import type {
  CancelOrderResult,
  CartQuote,
  OrderDetailDto,
  PlaceOrderActionResult,
  ResumePaymentResult,
  SyncPaymentResult,
} from "./types";

const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const LOOKUP_MAX_PER_IP = 10;
const LOOKUP_MAX_PER_ORDER = 5;
const SYNC_WINDOW_MS = 60 * 1000;
const SYNC_MAX_PER_ORDER = 20;
const RESUME_MAX_PER_ORDER = 10;

// ------------------------------------------------------------------ customer

/**
 * Place an order. Allowed for guests (anonymous session, D11). For Maya the
 * result carries `redirectUrl`; the order stays unpaid until Maya confirms it
 * (webhook or return-path sync, both via reconcileMayaPayment).
 */
export async function placeOrderAction(
  input: unknown,
): Promise<ActionResult<PlaceOrderActionResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const parsed = parseInput(createOrderSchema, input);

    const provider = parsed.paymentMethod === "maya" ? getPaymentProvider() : null;
    if (parsed.paymentMethod === "maya" && !provider) {
      throw new ValidationError("Online payment is not available right now.", {
        paymentMethod: "Online payment is not available right now.",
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

    // Maya has no idempotency key: never create a second checkout for the same order
    // (retry / double submit). Reuse the stored one even if it is past its life; reconcile
    // will cancel the order and the customer starts over.
    if (order.mayaCheckoutId && order.mayaCheckoutUrl) {
      return { ...result, redirectUrl: order.mayaCheckoutUrl };
    }

    let checkoutId: string | undefined;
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
      checkoutId = session.checkoutId;
      if (await setMayaCheckout(db, order.id, session.checkoutId, session.url)) {
        return { ...result, redirectUrl: session.url };
      }
      // Lost a race with a concurrent submission that stored its checkout first. Hand out
      // the WINNER's URL only; the order stays valid, so do not cancel it.
      console.warn("[checkout] discarding duplicate Maya checkout", {
        orderId: order.id,
        losingCheckoutId: session.checkoutId,
      });
      const winner = await getOrderById(db, order.id);
      if (!winner?.mayaCheckoutUrl) throw new Error("Stored Maya checkout missing after race");
      return { ...result, redirectUrl: winner.mayaCheckoutUrl };
    } catch (err) {
      // Never leave an unpayable Maya order holding stock: cancel + restock.
      // If Maya created a checkout but we failed to store it, a later payment is still
      // matched by order id (reconcile) and flagged for refund; log the id for support.
      console.error("[checkout] could not start Maya checkout", { orderId: order.id, checkoutId }, err);
      const cancelled = await cancelOrder(
        db,
        { id: null, role: "system" },
        order.id,
        { reason: "Cancelled automatically (payment could not be started)." },
      );
      await afterCancel(order.id, cancelled);
      throw new ConflictError(
        "We could not start the Maya payment. Nothing was charged. Please try again or choose cash on delivery.",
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
 * Return-path reconciliation. Webhooks cannot reach localhost and may be late, so
 * the success/order pages call this on load. The caller (owner or admin) only
 * names an order; the state always comes from a server-to-Maya fetch, so the
 * browser proves nothing. Rate limited per user and order.
 */
export async function syncMayaPaymentAction(
  input: unknown,
): Promise<ActionResult<SyncPaymentResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId } = parseInput(orderIdSchema, input);
    const order = await getOrderById(db, orderId);
    if (!order || (user.role !== "admin" && order.userId !== user.id)) throw new NotFoundError(); // AUTH-04
    if (!consumeRateLimit(`maya-sync:${user.id}:${orderId}`, SYNC_MAX_PER_ORDER, SYNC_WINDOW_MS)) {
      throw new RateLimitedError();
    }

    const result = await reconcileMayaPayment(db, orderId);
    if (result.stockRestored) await invalidateStockCaches(orderId);
    if (result.changed) invalidateOrderPages(orderId);

    const fresh = (await getOrderById(db, orderId)) ?? order;
    return {
      orderId,
      outcome: result.outcome,
      changed: result.changed,
      paymentStatus: fresh.paymentStatus as SyncPaymentResult["paymentStatus"],
      orderStatus: fresh.status as SyncPaymentResult["orderStatus"],
    };
  });
}

/**
 * "Pay now": reconcile with Maya first, then return the stored checkout URL only
 * if Maya still says the checkout is open. The order is never marked paid on the
 * client's word; reconcileMayaPayment decides.
 */
export async function resumeMayaPaymentAction(
  input: unknown,
): Promise<ActionResult<ResumePaymentResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId } = parseInput(resumePaymentSchema, input);
    const provider = getPaymentProvider();
    if (!provider) throw new ValidationError("Online payment is not available right now.");
    if (!consumeRateLimit(`maya-resume:${user.id}:${orderId}`, RESUME_MAX_PER_ORDER, SYNC_WINDOW_MS)) {
      throw new RateLimitedError();
    }
    const { url } = await getPayableMayaOrder(db, user.id, orderId);

    const result = await reconcileMayaPayment(db, orderId, provider);
    if (result.stockRestored) await invalidateStockCaches(orderId);
    if (result.changed) invalidateOrderPages(orderId);

    if (result.outcome === "open") return { url };
    switch (result.outcome) {
      case "paid":
      case "already_paid":
      case "settled":
      case "amount_mismatch":
        throw new ConflictError("Your payment is being confirmed. Please refresh this page in a moment.");
      case "failed":
        throw new ConflictError(
          "The payment did not go through, so the order was cancelled and the items released. Please place a new order.",
        );
      default:
        throw new ConflictError(
          "This payment session has expired and the order was cancelled. Please place a new order.",
        );
    }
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
    const { orderId, status, note, expectedStatus, shipment } = parseInput(updateOrderStatusSchema, input);
    const result = await updateOrderStatus(db, admin, orderId, status, note, {
      expected: expectedStatus ? { status: expectedStatus } : undefined,
      shipment,
    });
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
