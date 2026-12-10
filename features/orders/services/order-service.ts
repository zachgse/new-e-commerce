import "server-only";
import type { Database } from "@/lib/db/client";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import type { Order, Product } from "@/lib/db/schema";
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  canTransition,
  type Courier,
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
import {
  PAYMENT_CURRENCY,
  getPaymentProvider,
  type PaymentProvider,
} from "@/features/payments";
import { canTransitionPayment } from "../payment-transitions";
import { COURIER_LABEL } from "../labels";
import {
  ITEM_ERROR_PREFIX,
  shipmentSchema,
  createOrderSchema,
  type CreateOrderInput,
  type ParsedCreateOrder,
} from "../schemas";
import type {
  CancelOrderResult,
  MayaReconcileOutcome,
  OrderActor,
  PlaceOrderResult,
} from "../types";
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
  getOrderById,
  hasHistoryNote,
  lockProducts,
  setOrderShipped,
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

// ------------------------------------------------- shared validation + pricing

/** Re-validate (defense in depth) and merge duplicate lines. Throws ValidationError. */
export function parseOrderInput(rawInput: CreateOrderInput): ParsedCreateOrder {
  const parsed = createOrderSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fe: FieldErrors = {};
    for (const issue of parsed.error.issues) fe[issue.path.join(".") || "_"] ??= issue.message;
    throw new ValidationError(undefined, fe);
  }
  return parsed.data;
}

export function assertShippingFee(config: OrderConfig): void {
  if (!Number.isSafeInteger(config.shippingFeeCents) || config.shippingFeeCents < 0) {
    throw new Error("Invalid shipping fee configuration");
  }
}

export type PricedLine = { product: Product; quantity: number; unitCents: number; lineCents: number };

/**
 * The ordering rules shared by createOrder (locked rows) and the Maya checkout
 * click (plain reads): only active products with enough stock, prices from the
 * product rows. Per-line problems come back as `items.<id>` field errors
 * ("unavailable" | "stock:N"), which the checkout UI already understands.
 */
export function priceOrderLines(
  byId: Map<string, Product>,
  items: ParsedCreateOrder["items"],
  shippingCents: number,
): { lines: PricedLine[]; subtotalCents: number; totalCents: number } {
  const fieldErrors: FieldErrors = {};
  for (const line of items) {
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

  const lines = items.map((line) => {
    const p = byId.get(line.productId)!;
    const unitCents = toCents(p.amount);
    return { product: p, quantity: line.quantity, unitCents, lineCents: unitCents * line.quantity };
  });
  const subtotalCents = lines.reduce((sum, l) => sum + l.lineCents, 0);
  const totalCents = subtotalCents + shippingCents;
  if (!Number.isSafeInteger(totalCents)) throw new ValidationError("Order total is too large.");
  return { lines, subtotalCents, totalCents };
}

// ---------------------------------------------------------------- createOrder

/**
 * Shared transactional order creation. Not reachable from customer checkout:
 * createOrderSchema accepts only "maya" and customer orders are created by
 * finalizeMayaCheckout after a verified payment. Kept as the shared creation path
 * used by tests.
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
  assertShippingFee(config);
  const input = parseOrderInput(rawInput);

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

    const shippingCents = config.shippingFeeCents;
    const discountCents = 0;
    const { lines, subtotalCents, totalCents } = priceOrderLines(byId, input.items, shippingCents);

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
 * transaction (AUDIT-02). Customer and system actors (customer cancel, Maya
 * reconciliation, payment-expiry cancel) are never logged. The admin email comes from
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
  /** Payment reconciliation: only cancel a still-unpaid pending order. */
  onlyIfUnpaidPending?: boolean;
  /** Also record the payment as failed (Maya reported a failed attempt). */
  markPaymentFailed?: boolean;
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
      const unpaid = order.paymentStatus === "unpaid" || order.paymentStatus === "failed";
      if (order.status !== "pending" || !unpaid) return null;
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
    if (options.markPaymentFailed && order.paymentStatus === "unpaid") {
      await setPaymentStatus(tx, orderId, "failed");
    }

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
  options: {
    expected?: ExpectedOrderState;
    audit?: AuditContext;
    /** Required when moving to shipped (D16); rejected for any other status. */
    shipment?: { courier: Courier; trackingNumber: string };
  } = {},
): Promise<{ orderId: string; status: OrderStatus; changed: boolean; stockRestored: boolean }> {
  assertAdminActor(actor);
  if (to !== "shipped" && options.shipment) {
    throw new ValidationError("Tracking details can only be set when shipping an order.", {
      "shipment.trackingNumber": "Tracking details can only be set when shipping an order.",
    });
  }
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
    // Shipping needs a courier and tracking number (D16); checked after the
    // stale-state and transition guards so those errors keep precedence.
    let shipment: { courier: Courier; trackingNumber: string } | undefined;
    if (to === "shipped") {
      const parsed = shipmentSchema.safeParse(options.shipment);
      if (!parsed.success) {
        throw new ValidationError("Enter the J&T tracking number.", {
          "shipment.trackingNumber": options.shipment
            ? (parsed.error.issues[0]?.message ?? "Enter the J&T tracking number.")
            : "Enter the J&T tracking number.",
        });
      }
      shipment = parsed.data;
    }
    const trimmed = note?.trim();
    let historyNote: string | null = trimmed || null;
    const changes: Record<string, readonly [unknown, unknown]> = { status: [from, to] };
    if (shipment) {
      await setOrderShipped(tx, orderId, shipment);
      const shipNote = `Shipped via ${COURIER_LABEL[shipment.courier]}, tracking no. ${shipment.trackingNumber}`;
      historyNote = trimmed ? `${shipNote}. ${trimmed}` : shipNote;
      changes.courier = [order.courier, shipment.courier];
      changes.trackingNumber = [order.trackingNumber, shipment.trackingNumber];
    } else {
      await setOrderStatus(tx, orderId, to);
    }
    await insertHistory(tx, {
      orderId,
      status: to,
      note: historyNote,
      changedBy: actor.id,
    });
    await auditAdminOrder(tx, actor, order, {
      action: "order.status_change",
      changes,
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
    const changes: Record<string, readonly [unknown, unknown]> = { paymentStatus: [from, to] };
    // D16: a paid pending order moves on to processing in the same transaction.
    if (to === "paid" && order.status === "pending") {
      await setOrderStatus(tx, orderId, "processing");
      await insertHistory(tx, {
        orderId,
        status: "processing",
        note: "Payment received; order is now being processed.",
        changedBy: actor.id,
      });
      changes.status = ["pending", "processing"];
    }
    await auditAdminOrder(tx, actor, order, {
      action: "order.payment_status_change",
      changes,
      audit: options.audit,
    });
    return { orderId, paymentStatus: to, changed: true };
  });
}

// ------------------------------------------------------------- Maya payments
// Maya webhooks are unsigned, so nothing in a webhook body (or in the browser)
// is trusted. The single entry point below re-fetches the payment state from
// Maya with the secret key and then applies it idempotently.

export type MayaPaidResult = "paid" | "already_paid" | "ignored" | "amount_mismatch";

/**
 * Payments are looked up by order id (the Maya reference number), so only the
 * payment method matters. A checkout id is NOT required: if Maya created a
 * checkout but storing it failed, a later payment must still be recorded.
 */
function isMayaOrder(order: Order): boolean {
  return order.paymentMethod === "maya";
}

export async function markOrderPaidByMaya(
  db: Database,
  event: { orderId: string; amountCents: number; currency: string; paidCount?: number },
): Promise<MayaPaidResult> {
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, event.orderId);
    if (!order || !isMayaOrder(order)) return "ignored";
    if (order.paymentStatus !== "unpaid" && order.paymentStatus !== "failed") {
      return "already_paid";
    }
    if (
      event.amountCents !== toCents(order.totalAmount) ||
      event.currency.toUpperCase() !== PAYMENT_CURRENCY
    ) {
      return "amount_mismatch";
    }
    await setPaymentStatus(tx, order.id, "paid");
    // D16: a paid pending order moves on to processing in the same transaction.
    const startProcessing = order.status === "pending";
    if (startProcessing) await setOrderStatus(tx, order.id, "processing");
    await insertHistory(tx, {
      orderId: order.id,
      status: startProcessing ? "processing" : (order.status as OrderStatus),
      note:
        order.status === "cancelled"
          ? "Payment confirmed by Maya after the order was cancelled; an admin must refund it."
          : startProcessing
            ? "Payment confirmed by Maya; order is now being processed."
            : "Payment confirmed by Maya.",
      changedBy: null,
    });
    await addDuplicatePaymentNote(tx, order, event.paidCount ?? 1);
    return "paid";
  });
}

/**
 * Maya has no checkout idempotency key, so a customer could pay twice. When Maya
 * holds more than one successful payment, add ONE history note per count telling
 * an admin to refund the extras. Idempotent: skipped if a row with the exact same
 * note already exists (checked under the caller's row lock). Never changes
 * statuses or stock. Returns true when a note was added.
 */
export async function addDuplicatePaymentNote(
  tx: Database,
  order: Order,
  paidCount: number,
): Promise<boolean> {
  if (paidCount <= 1) return false;
  const note = `Maya reported ${paidCount} successful payments for this order; an admin must refund the extra payment(s).`;
  if (await hasHistoryNote(tx, order.id, note)) return false;
  await insertHistory(tx, {
    orderId: order.id,
    status: order.status as OrderStatus,
    note,
    changedBy: null,
  });
  return true;
}

/** Paid order + more than one successful Maya payment: flag it (no status/stock change). */
async function flagDuplicatePayments(
  db: Database,
  orderId: string,
  paidCount: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (!order || !isMayaOrder(order) || order.paymentStatus !== "paid") return false;
    return addDuplicatePaymentNote(tx, order, paidCount);
  });
}

export type MayaReconcileResult = {
  outcome: MayaReconcileOutcome;
  /** True when this call changed the order (paid, or cancelled). */
  changed: boolean;
  /** True when this call restored stock (catalog caches must be invalidated). */
  stockRestored: boolean;
};

export const NO_CHANGE = (outcome: MayaReconcileOutcome): MayaReconcileResult => ({
  outcome,
  changed: false,
  stockRestored: false,
});

/**
 * The ONE trusted way a Maya order's payment/lifecycle is updated from Maya.
 * Called by the webhook, the return-path sync action and "Pay now". Maya is the
 * only source of truth: callers pass an order id, never a state.
 *
 *  paid    -> payment_status paid (amount + PHP verified against the order total)
 *  failed  -> cancel + restock, payment_status failed (a failed checkout can't be retried)
 *  expired -> cancel + restock
 *  open    -> no-op
 *
 * With `recheckSettled`, an already-paid order is re-checked and extra successful
 * payments are flagged for refund (outcome `duplicate_payment`).
 * Idempotent and safe under concurrent calls (row lock; stock restore is claimed once).
 * A Maya network/API error throws; the caller decides how to surface it.
 */
export async function reconcileMayaPayment(
  db: Database,
  orderId: string,
  provider: PaymentProvider | null = getPaymentProvider(),
  options: { recheckSettled?: boolean } = {},
): Promise<MayaReconcileResult> {
  const order = await getOrderById(db, orderId);
  if (!order || !isMayaOrder(order) || !provider) return NO_CHANGE("ignored");
  if (order.paymentStatus !== "unpaid" && order.paymentStatus !== "failed") {
    // A second payment usually lands AFTER the order is paid. With recheckSettled (the
    // webhook) ask Maya once more and flag extra payments; nothing else is changed.
    if (options.recheckSettled && order.paymentStatus === "paid") {
      const state = await provider.getPaymentState({ id: order.id, createdAt: order.createdAt });
      if (state.status === "paid" && (state.paidCount ?? 1) > 1) {
        const added = await flagDuplicatePayments(db, order.id, state.paidCount ?? 1);
        if (added) return { outcome: "duplicate_payment", changed: true, stockRestored: false };
      }
    }
    return NO_CHANGE("settled");
  }

  const state = await provider.getPaymentState({ id: order.id, createdAt: order.createdAt });
  switch (state.status) {
    case "open":
      return NO_CHANGE("open");
    case "paid": {
      const result = await markOrderPaidByMaya(db, {
        orderId: order.id,
        amountCents: state.amountCents,
        currency: state.currency,
        paidCount: state.paidCount,
      });
      if (result === "amount_mismatch") {
        console.error("[maya] amount/currency mismatch, order not marked paid", { orderId: order.id });
      }
      return { outcome: result, changed: result === "paid", stockRestored: false };
    }
    case "failed":
    case "expired": {
      const failed = state.status === "failed";
      const cancelled = await cancelInternal(db, { id: null, role: "system" }, order.id, {
        onlyIfUnpaidPending: true,
        markPaymentFailed: failed,
        reason: failed
          ? "Cancelled automatically (Maya reported that the payment failed)."
          : "Cancelled automatically (payment session expired).",
      });
      if (!cancelled) return NO_CHANGE("ignored");
      return {
        outcome: state.status,
        changed: cancelled.changed,
        stockRestored: cancelled.stockRestored,
      };
    }
  }
}
