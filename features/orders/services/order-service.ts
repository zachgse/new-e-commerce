import "server-only";
import type { Database } from "@/lib/db/client";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import type { Order } from "@/lib/db/schema";
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  canTransition,
  type OrderStatus,
  type PaymentStatus,
} from "@/lib/domain/constants";
import { fromCents, toCents } from "@/lib/domain/money";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type FieldErrors,
} from "@/lib/errors";
import { diffChanges } from "@/features/audit-log/diff";
import { recordAdminAudit } from "@/features/audit-log/service";
import type { AuditContext } from "@/features/audit-log/types";
import type { AdminAuditAction } from "@/lib/domain/constants";
import { canTransitionPayment } from "../payment-transitions";
import {
  ITEM_ERROR_PREFIX,
  createOrderSchema,
  type CreateOrderInput,
} from "../schemas";
import type { CancelOrderResult, OrderActor, PlaceOrderResult } from "../types";
import {
  claimStockRestore,
  decrementStock,
  getUserEmail,
  findOrderByIdempotencyKey,
  getItemsForOrder,
  incrementStock,
  insertHistory,
  insertOrderIfNew,
  insertOrderItems,
  lockOrder,
  lockOrderByStripeSession,
  lockProducts,
  setOrderStatus,
  setPaymentStatus,
} from "../repositories/order-repository";

export type OrderConfig = { shippingFeeCents: number };

/** Minimal customer identity needed to place an order (AppUser satisfies it). */
export type OrderCustomer = { id: string; status: string };

const toResult = (o: Order): PlaceOrderResult => ({
  orderId: o.id,
  orderNumber: o.orderNumber,
  totalCents: toCents(o.totalAmount),
  paymentMethod: o.paymentMethod as PlaceOrderResult["paymentMethod"],
});

// ---------------------------------------------------------------- createOrder

/**
 * Place an order (ORD-01..08, ORD-13, INV-02..05, D6).
 * One transaction: lock products -> validate -> insert order/items/history ->
 * guarded stock decrement. Any failure rolls back everything. Prices and totals
 * come only from the locked product rows; client prices are not accepted.
 */
export async function createOrder(
  db: Database,
  actor: OrderCustomer,
  rawInput: CreateOrderInput,
  config: OrderConfig,
): Promise<PlaceOrderResult> {
  if (actor.status !== "active") throw new ForbiddenError("This account has been deactivated.");
  if (!Number.isSafeInteger(config.shippingFeeCents) || config.shippingFeeCents < 0) {
    throw new Error("Invalid shipping fee configuration");
  }
  // Re-validate (defense in depth) and merge duplicate lines.
  const parsed = createOrderSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fe: FieldErrors = {};
    for (const issue of parsed.error.issues) fe[issue.path.join(".") || "_"] ??= issue.message;
    throw new ValidationError(undefined, fe);
  }
  const input = parsed.data;

  return db.transaction(async (tx) => {
    // Duplicate submission (double click / retry): return the existing order.
    const existing = await findOrderByIdempotencyKey(tx, actor.id, input.idempotencyKey);
    if (existing) return toResult(existing);

    const locked = await lockProducts(
      tx,
      input.items.map((i) => i.productId),
    );
    // Product locks serialize concurrent identical submissions: re-check the
    // idempotency key now, so the loser returns the winner's order instead of
    // failing stock validation against stock the winner already took.
    const raced = await findOrderByIdempotencyKey(tx, actor.id, input.idempotencyKey);
    if (raced) return toResult(raced);
    const byId = new Map(locked.map((p) => [p.id, p]));

    const fieldErrors: FieldErrors = {};
    for (const line of input.items) {
      const p = byId.get(line.productId);
      if (!p || p.status !== "active") {
        fieldErrors[`${ITEM_ERROR_PREFIX}${line.productId}`] = "unavailable";
      } else if (p.stock < line.quantity) {
        fieldErrors[`${ITEM_ERROR_PREFIX}${line.productId}`] = `stock:${p.stock}`;
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      throw new ValidationError(
        "Some items are no longer available in the requested quantity.",
        fieldErrors,
      );
    }

    const lines = input.items.map((line) => {
      const p = byId.get(line.productId)!;
      const unitCents = toCents(p.amount);
      return { product: p, quantity: line.quantity, unitCents, lineCents: unitCents * line.quantity };
    });
    const subtotalCents = lines.reduce((sum, l) => sum + l.lineCents, 0);
    const shippingCents = config.shippingFeeCents;
    const discountCents = 0;
    const totalCents = subtotalCents + shippingCents - discountCents;
    if (!Number.isSafeInteger(totalCents)) throw new ValidationError("Order total is too large.");

    const order = await insertOrderIfNew(tx, {
      userId: actor.id,
      contactEmail: input.contactEmail,
      status: "pending",
      paymentStatus: "unpaid",
      paymentMethod: input.paymentMethod,
      subtotal: fromCents(subtotalCents),
      shippingFee: fromCents(shippingCents),
      discountAmount: fromCents(discountCents),
      totalAmount: fromCents(totalCents),
      shippingName: input.shipping.name,
      shippingPhone: input.shipping.phone,
      shippingAddress: input.shipping.address,
      notes: input.notes ?? null,
      stockDeducted: true,
      idempotencyKey: input.idempotencyKey,
    });
    if (!order) {
      // Lost the race against a concurrent identical submission: it committed
      // first, so return its order and touch nothing else.
      const winner = await findOrderByIdempotencyKey(tx, actor.id, input.idempotencyKey);
      if (!winner) throw new ConflictError();
      return toResult(winner);
    }

    await insertOrderItems(
      tx,
      lines.map((l) => ({
        orderId: order.id,
        productId: l.product.id,
        productName: l.product.name,
        productImage: l.product.image,
        unitPrice: fromCents(l.unitCents),
        quantity: l.quantity,
        lineTotal: fromCents(l.lineCents),
      })),
    );
    await insertHistory(tx, {
      orderId: order.id,
      status: "pending",
      note: "Order placed.",
      changedBy: actor.id,
    });

    // Rows are locked (id order), so these can't fail unless a bug slipped in;
    // the guard + assertion keep stock non-negative regardless (NFR-06).
    for (const l of [...lines].sort((a, b) => (a.product.id < b.product.id ? -1 : 1))) {
      const okUpdate = await decrementStock(tx, l.product.id, l.quantity);
      if (!okUpdate) {
        throw new ValidationError("Some items are no longer available in the requested quantity.", {
          [`${ITEM_ERROR_PREFIX}${l.product.id}`]: "stock:0",
        });
      }
    }
    return toResult(order);
  });
}

// ---------------------------------------------------------------- cancelOrder

/**
 * Optional stale-state guard (admin assistant, AI-11). Checked against the row
 * locked by the same transaction that writes, so check and write are atomic.
 * A mismatch throws ConflictError and changes nothing.
 */
export type ExpectedOrderState = { status?: OrderStatus; paymentStatus?: PaymentStatus };

function assertExpected(order: Order, expected: ExpectedOrderState | undefined): void {
  if (!expected) return;
  const staleStatus = expected.status !== undefined && order.status !== expected.status;
  const stalePayment = expected.paymentStatus !== undefined && order.paymentStatus !== expected.paymentStatus;
  if (staleStatus || stalePayment) {
    const now = staleStatus ? `status ${order.status}` : `payment status ${order.paymentStatus}`;
    throw new ConflictError(`Changed since proposed (now ${now}), ask again.`);
  }
}

/**
 * Audit entry for an admin order write (D15). Called inside the write's
 * transaction (AUDIT-02). Customer and system actors (customer cancel, Stripe
 * webhooks, session-expiry cancel) are never logged. The admin email comes from
 * the actor object (AppUser has it) or, failing that, is read in the same tx.
 */
async function auditAdminOrder(
  tx: Database,
  actor: OrderActor,
  order: Order,
  entry: {
    action: AdminAuditAction;
    changes: Record<string, readonly [unknown, unknown]>;
    metadata?: Record<string, unknown> | null;
    audit?: AuditContext;
  },
): Promise<void> {
  if (actor.role !== "admin" || actor.id === null) return;
  const given = (actor as { email?: unknown }).email;
  const email = typeof given === "string" && given ? given : await getUserEmail(tx, actor.id);
  if (!email) throw new Error("Cannot record audit entry: acting admin not found.");
  await recordAdminAudit(tx, {
    actor: { id: actor.id, email },
    action: entry.action,
    entityType: "order",
    entityId: order.id,
    entityLabel: order.orderNumber,
    changes: diffChanges(entry.changes),
    metadata: entry.metadata,
    audit: entry.audit,
  });
}

type CancelOptions = {
  reason?: string;
  expected?: ExpectedOrderState;
  audit?: AuditContext;
  /** Webhook expiry: only cancel a still-unpaid pending order. */
  onlyIfUnpaidPending?: boolean;
};

/**
 * Cancel an order (ORD-09/10, INV-06/07). Idempotent: cancelling a cancelled
 * order succeeds without restoring stock again. Stock is restored only when
 * this call wins the `stock_restored_at` guard.
 * Returns null only when `onlyIfUnpaidPending` is set and the order no longer
 * qualifies (e.g. it was paid meanwhile).
 */
async function cancelInternal(
  db: Database,
  actor: OrderActor,
  orderId: string,
  options: CancelOptions,
): Promise<CancelOrderResult | null> {
  if (actor.role !== "system" && "status" in actor && actor.status && actor.status !== "active") {
    throw new ForbiddenError("This account has been deactivated.");
  }
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order) throw new NotFoundError();

    const isPrivileged = actor.role === "admin" || actor.role === "system";
    if (!isPrivileged && order.userId !== actor.id) throw new NotFoundError(); // AUTH-04
    assertExpected(order, options.expected);

    if (order.status === "cancelled") {
      return { orderId, status: "cancelled" as const, changed: false, stockRestored: false };
    }
    if (options.onlyIfUnpaidPending) {
      if (order.status !== "pending" || order.paymentStatus !== "unpaid") return null;
    }
    if (!isPrivileged && !CUSTOMER_CANCELLABLE_STATUSES.includes(order.status as OrderStatus)) {
      throw new ConflictError(
        "This order can no longer be cancelled online. Please contact support.",
      );
    }
    if (!canTransition(order.status as OrderStatus, "cancelled")) {
      throw new ConflictError(`A ${order.status} order cannot be cancelled.`);
    }

    await setOrderStatus(tx, orderId, "cancelled");

    let stockRestored = false;
    if (await claimStockRestore(tx, orderId)) {
      const items = await getItemsForOrder(tx, orderId); // ordered by product id
      for (const item of items) await incrementStock(tx, item.productId, item.quantity);
      stockRestored = true;
    }

    const notes: string[] = [options.reason?.trim() || defaultCancelNote(actor)];
    if (order.paymentStatus === "paid" || order.paymentStatus === "partially_refunded") {
      notes.push("Payment was already received; an admin must refund it.");
    }
    await insertHistory(tx, {
      orderId,
      status: "cancelled",
      note: notes.join(" "),
      changedBy: actor.id,
    });
    const reason = options.reason?.trim();
    await auditAdminOrder(tx, actor, order, {
      action: "order.cancel",
      changes: { status: [order.status, "cancelled"] },
      metadata: { ...(reason ? { reason } : {}), stockRestored },
      audit: options.audit,
    });
    return { orderId, status: "cancelled" as const, changed: true, stockRestored };
  });
}

function defaultCancelNote(actor: OrderActor): string {
  if (actor.role === "system") return "Cancelled automatically (payment session expired).";
  if (actor.role === "admin") return "Cancelled by an administrator.";
  return "Cancelled by the customer.";
}

export async function cancelOrder(
  db: Database,
  actor: OrderActor,
  orderId: string,
  options: { reason?: string; expected?: ExpectedOrderState; audit?: AuditContext } = {},
): Promise<CancelOrderResult> {
  const r = await cancelInternal(db, actor, orderId, {
    reason: options.reason,
    expected: options.expected,
    audit: options.audit,
  });
  if (!r) throw new ConflictError(); // unreachable without onlyIfUnpaidPending
  return r;
}

// ---------------------------------------------------------- admin transitions

export async function updateOrderStatus(
  db: Database,
  actor: OrderActor,
  orderId: string,
  to: OrderStatus,
  note?: string,
  options: { expected?: ExpectedOrderState; audit?: AuditContext } = {},
): Promise<{ orderId: string; status: OrderStatus; changed: boolean; stockRestored: boolean }> {
  assertAdminActor(actor);
  if (to === "cancelled") {
    const r = await cancelInternal(db, actor, orderId, {
      reason: note,
      expected: options.expected,
      audit: options.audit,
    });
    if (!r) throw new ConflictError();
    return { orderId, status: "cancelled", changed: r.changed, stockRestored: r.stockRestored };
  }
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order) throw new NotFoundError();
    assertExpected(order, options.expected);
    const from = order.status as OrderStatus;
    // Re-requesting the current status is an idempotent no-op (no history row).
    if (from === to) return { orderId, status: to, changed: false, stockRestored: false };
    if (!canTransition(from, to)) {
      throw new ConflictError(`An order cannot move from ${from} to ${to}.`);
    }
    await setOrderStatus(tx, orderId, to);
    await insertHistory(tx, {
      orderId,
      status: to,
      note: note?.trim() || null,
      changedBy: actor.id,
    });
    const trimmed = note?.trim();
    await auditAdminOrder(tx, actor, order, {
      action: "order.status_change",
      changes: { status: [from, to] },
      metadata: trimmed ? { note: trimmed } : null,
      audit: options.audit,
    });
    return { orderId, status: to, changed: true, stockRestored: false };
  });
}

export async function updatePaymentStatus(
  db: Database,
  actor: OrderActor,
  orderId: string,
  to: PaymentStatus,
  options: { expected?: ExpectedOrderState; audit?: AuditContext } = {},
): Promise<{ orderId: string; paymentStatus: PaymentStatus; changed: boolean }> {
  assertAdminActor(actor);
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order) throw new NotFoundError();
    assertExpected(order, options.expected);
    const from = order.paymentStatus as PaymentStatus;
    if (from === to) return { orderId, paymentStatus: to, changed: false };
    if (!canTransitionPayment(from, to)) {
      throw new ConflictError(`Payment cannot move from ${from} to ${to}.`);
    }
    await setPaymentStatus(tx, orderId, to);
    await insertHistory(tx, {
      orderId,
      status: order.status as OrderStatus,
      note: `Payment status changed: ${from} -> ${to}.`,
      changedBy: actor.id,
    });
    await auditAdminOrder(tx, actor, order, {
      action: "order.payment_status_change",
      changes: { paymentStatus: [from, to] },
      audit: options.audit,
    });
    return { orderId, paymentStatus: to, changed: true };
  });
}

// -------------------------------------------------------------- Stripe events
// Called only from the signature-verified webhook (never from client input).

export type StripePaymentEvent = {
  orderId: string;
  sessionId: string;
};

export type StripePaidResult = "paid" | "already_paid" | "ignored" | "amount_mismatch";

export async function markOrderPaidByStripe(
  db: Database,
  event: StripePaymentEvent & { amountTotalCents: number | null; currency: string | null },
  config: { currency: string },
): Promise<StripePaidResult> {
  return db.transaction(async (tx) => {
    const order = await lockOrderByStripeSession(tx, event.sessionId);
    if (!order || order.id !== event.orderId || order.paymentMethod !== "stripe") return "ignored";
    if (order.paymentStatus !== "unpaid" && order.paymentStatus !== "failed") {
      return "already_paid";
    }
    if (
      event.amountTotalCents !== toCents(order.totalAmount) ||
      (event.currency ?? "").toLowerCase() !== config.currency.toLowerCase()
    ) {
      return "amount_mismatch";
    }
    await setPaymentStatus(tx, order.id, "paid");
    await insertHistory(tx, {
      orderId: order.id,
      status: order.status as OrderStatus,
      note:
        order.status === "cancelled"
          ? "Payment confirmed by Stripe after the order was cancelled; an admin must refund it."
          : "Payment confirmed by Stripe.",
      changedBy: null,
    });
    return "paid";
  });
}

export async function markOrderPaymentFailedByStripe(
  db: Database,
  event: StripePaymentEvent,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const order = await lockOrderByStripeSession(tx, event.sessionId);
    if (!order || order.id !== event.orderId || order.paymentMethod !== "stripe") return false;
    if (order.paymentStatus !== "unpaid") return false;
    await setPaymentStatus(tx, order.id, "failed");
    await insertHistory(tx, {
      orderId: order.id,
      status: order.status as OrderStatus,
      note: "Stripe reported that the payment failed.",
      changedBy: null,
    });
    return true;
  });
}

/** checkout.session.expired: cancel + restock an order that was never paid. */
export async function cancelExpiredStripeOrder(
  db: Database,
  event: StripePaymentEvent,
): Promise<CancelOrderResult | null> {
  // Verify the session/order pairing before acting.
  const matched = await db.transaction(async (tx) => {
    const order = await lockOrderByStripeSession(tx, event.sessionId);
    return Boolean(order && order.id === event.orderId && order.paymentMethod === "stripe");
  });
  if (!matched) return null;
  return cancelInternal(db, { id: null, role: "system" }, event.orderId, {
    onlyIfUnpaidPending: true,
  });
}
