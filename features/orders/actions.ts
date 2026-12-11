"use server";

// Thin server actions: authenticate -> validate -> call service -> invalidate.
// All business rules live in services/order-service.ts (AUTH-05, ORD-13).
import { headers } from "next/headers";
import { requireAdmin, requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import type { OrderStatus, PaymentStatus } from "@/lib/domain/constants";
import { toCents } from "@/lib/domain/money";
import { ConflictError, NotFoundError, RateLimitedError, ValidationError } from "@/lib/errors";
import { clientIpFrom, consumeRateLimit } from "@/lib/rate-limit";
import { runAction, parseInput } from "@/lib/actions/run-action";
import type { ActionResult } from "@/lib/actions/result";
import { getEnv } from "@/lib/env";
import { getPaymentProvider } from "@/features/payments";
import { formatShippingAddress } from "@/features/locations/format";
import { resolveBarangay } from "@/features/locations/service";
import {
  adminCancelOrderSchema,
  cancelOrderSchema,
  createOrderSchema,
  guestLookupSchema,
  orderIdSchema,
  placeOrderSchema,
  quoteCartSchema,
  resumePaymentSchema,
  updateOrderStatusSchema,
  updatePaymentStatusSchema,
} from "./schemas";
import { afterCancel, invalidateOrderPages, invalidateStockCaches } from "./after-write";
import { getOrderById } from "./repositories/order-repository";
import {
  cancelOrder,
  confirmGuestOrderReceived,
  confirmOrderReceived,
  reconcileMayaPayment,
  updateOrderStatus,
  updatePaymentStatus,
} from "./services/order-service";
import { finalizeMayaCheckout, prepareMayaCheckout } from "./services/maya-checkout";
import { getPayableMayaOrder, lookupGuestOrder, quoteCart } from "./services/order-queries";
import type {
  CancelOrderResult,
  CartQuote,
  ConfirmReceiptResult,
  OrderDetailDto,
  PlaceOrderActionResult,
  ResumePaymentResult,
  SyncPaymentResult,
} from "./types";

const LOOKUP_WINDOW_MS = 10 * 60 * 1000;
const LOOKUP_MAX_PER_IP = 10;
const LOOKUP_MAX_PER_ORDER = 5;
const CONFIRM_MAX_PER_IP = 20;
const SYNC_WINDOW_MS = 60 * 1000;
const SYNC_MAX_PER_ORDER = 20;
const SYNC_MAX_PER_USER = 60;
const SYNC_MAX_PER_IP = 60;
const RESUME_MAX_PER_ORDER = 10;

// ------------------------------------------------------------------ customer

/**
 * Place an order. The input carries a barangay code + specific address (placeOrderSchema); the
 * server composes the full address. Allowed for guests (anonymous session, D11).
 * Maya is the only payment method (COD removed for new orders, D4). Nothing is
 * written here: it validates the cart, starts a Maya checkout with signed metadata
 * and returns the payment URL. The order is created only after Maya confirms the payment
 * (finalizeMayaCheckout, via the webhook or the success-page sync).
 */
export async function placeOrderAction(
  input: unknown,
): Promise<ActionResult<PlaceOrderActionResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const form = parseInput(placeOrderSchema, input);
    // The client only sends a barangay code. Names come from the server's own PSGC data and
    // the composed text is what the order stores (D19, ORD-08, ORD-13).
    const place = await resolveBarangay(form.shipping.barangayCode);
    if (!place) {
      throw new ValidationError("Choose your barangay.", {
        "shipping.barangayCode": "Choose your barangay.",
      });
    }
    const { name, phone, address } = form.shipping;
    const parsed = parseInput(createOrderSchema, {
      ...form,
      shipping: { name, phone, address: formatShippingAddress(address, place) },
    });
    const config = { shippingFeeCents: toCents(getEnv().SHIPPING_FLAT_FEE) };

    const provider = getPaymentProvider();
    if (!provider) {
      throw new ValidationError("Online payment is not available right now.", {
        paymentMethod: "Online payment is not available right now.",
      });
    }
    const { redirectUrl } = await prepareMayaCheckout(db, user, parsed, config, provider);
    return { redirectUrl };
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

/** Customer confirms they received their own shipped order (D17). */
export async function confirmMyOrderReceivedAction(
  input: unknown,
): Promise<ActionResult<ConfirmReceiptResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId } = parseInput(orderIdSchema, input);
    const result = await confirmOrderReceived(db, user, orderId);
    if (result.changed) invalidateOrderPages(orderId);
    return result;
  });
}

/**
 * Guest confirms receipt through order number + contact email (D17). No session.
 * Rate limited per IP (own key) and per order number (shares the lookup per-order budget).
 */
export async function confirmGuestOrderReceivedAction(
  input: unknown,
): Promise<ActionResult<ConfirmReceiptResult>> {
  return runAction(async () => {
    const ip = clientIpFrom(await headers());
    if (!consumeRateLimit(`confirm-receipt:ip:${ip}`, CONFIRM_MAX_PER_IP, LOOKUP_WINDOW_MS)) {
      throw new RateLimitedError();
    }
    const parsed = parseInput(guestLookupSchema, input);
    if (
      !consumeRateLimit(
        `lookup:order:${parsed.orderNumber}`,
        LOOKUP_MAX_PER_ORDER,
        LOOKUP_WINDOW_MS,
      )
    ) {
      throw new RateLimitedError();
    }
    const result = await confirmGuestOrderReceived(db, parsed);
    if (result.changed) invalidateOrderPages(result.orderId);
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
 * Return-path finalization. Webhooks cannot reach localhost and may be late, so the
 * success page calls this. The caller only names a Maya reference (the future order
 * id); the state always comes from a server-to-Maya fetch, so the browser proves
 * nothing. Before the order exists only a minimal status is returned. Afterwards the
 * order must belong to the caller (or an admin). Rate limited per user and reference.
 */
export async function syncMayaPaymentAction(
  input: unknown,
): Promise<ActionResult<SyncPaymentResult>> {
  return runAction(async () => {
    const user = await requireUser();
    const { orderId: reference } = parseInput(orderIdSchema, input);
    const ip = clientIpFrom(await headers());
    if (
      !consumeRateLimit(`maya-sync-ip:${ip}`, SYNC_MAX_PER_IP, SYNC_WINDOW_MS) ||
      !consumeRateLimit(`maya-sync:${user.id}:${reference}`, SYNC_MAX_PER_ORDER, SYNC_WINDOW_MS) ||
      !consumeRateLimit(`maya-sync-user:${user.id}`, SYNC_MAX_PER_USER, SYNC_WINDOW_MS)
    ) {
      throw new RateLimitedError();
    }

    // An existing order is only ever touched for its owner or an admin (AUTH-04).
    const before = await getOrderById(db, reference);
    if (before && user.role !== "admin" && before.userId !== user.id) throw new NotFoundError();

    const result = await finalizeMayaCheckout(db, reference);
    const heldBy = result.orderId ?? reference;
    if (result.stockRestored || result.stockDeducted) await invalidateStockCaches(heldBy);
    if (result.changed) invalidateOrderPages(heldBy);

    const fresh = await getOrderById(db, heldBy);
    if (!fresh) {
      // Not paid (yet): nothing about any order is revealed.
      return {
        orderId: reference,
        outcome: result.outcome,
        changed: false,
        exists: false,
        paymentStatus: null,
        orderStatus: null,
      };
    }
    if (user.role !== "admin" && fresh.userId !== user.id) throw new NotFoundError();
    return {
      orderId: fresh.id,
      outcome: result.outcome,
      changed: result.changed,
      exists: true,
      paymentStatus: fresh.paymentStatus as PaymentStatus,
      orderStatus: fresh.status as OrderStatus,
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
    const { orderId, reason, expectedStatus, expectedPaymentStatus } = parseInput(
      adminCancelOrderSchema,
      input,
    );
    const expected =
      expectedStatus || expectedPaymentStatus
        ? { status: expectedStatus, paymentStatus: expectedPaymentStatus }
        : undefined;
    const result = await cancelOrder(db, admin, orderId, { reason, expected });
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
