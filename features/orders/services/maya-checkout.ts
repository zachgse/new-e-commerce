import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Database } from "@/lib/db/client";
import type { OrderStatus } from "@/lib/domain/constants";
import { fromCents } from "@/lib/domain/money";
import { getEnv } from "@/lib/env";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import {
  PAYMENT_CURRENCY,
  getPaymentProvider,
  type PaymentProvider,
} from "@/features/payments";
import { notifyOrderEvent } from "@/features/notifications/order-emails";
import type { CreateOrderInput } from "../schemas";
import {
  NO_CHANGE,
  addDuplicatePaymentNote,
  assertShippingFee,
  parseOrderInput,
  priceOrderLines,
  reconcileMayaPayment,
  type MayaReconcileResult,
  type OrderConfig,
  type OrderCustomer,
} from "./order-service";
import {
  decrementStock,
  findOrderByIdempotencyKey,
  getActiveProductsByIds,
  getOrderById,
  hasHistoryNote,
  insertHistory,
  insertOrderIfAbsent,
  insertOrderItems,
  lockOrder,
  lockProducts,
} from "../repositories/order-repository";
import type { MayaReconcileOutcome } from "../types";

// Checkout-first Maya payments (D4/D6, 2026-12-10). Clicking "Checkout" writes
// NOTHING to our database: the cart and shipping data travel inside the Maya
// checkout's `metadata`, signed with an HMAC. The order (order + items + history
// + stock deduction) is created only after Maya confirms a successful payment,
// by finalizeMayaCheckout. The public key can create checkouts, so metadata is
// forgeable until its signature is verified.

// ------------------------------------------------------------ signed metadata

/** Short keys keep the metadata small (Maya limits its size). */
const payloadSchema = z.object({
  /** Maya reference number = the future order id. */
  ref: z.uuid(),
  /** Customer (user id). */
  uid: z.uuid(),
  /** Checkout attempt id (idempotency key). */
  key: z.string().min(1).max(100),
  email: z.string().min(1).max(255),
  ship: z.object({
    name: z.string().min(1).max(200),
    phone: z.string().min(1).max(30),
    address: z.string().min(1).max(500),
  }),
  notes: z.string().max(500).optional(),
  pm: z.literal("maya"),
  items: z
    .array(
      z.object({
        id: z.uuid(),
        qty: z.number().int().min(1),
        /** Unit price in cents, from the product row at checkout time. */
        cents: z.number().int().min(0),
      }),
    )
    .min(1),
  /** Shipping fee in cents. */
  fee: z.number().int().min(0),
  /** Total in cents: items + fee. */
  total: z.number().int().min(0),
  /** Issued at (ms since epoch). */
  iat: z.number().int(),
});
export type CheckoutPayload = z.infer<typeof payloadSchema>;

const envelopeSchema = z.object({
  v: z.literal(1),
  p: z.unknown(),
  sig: z.string().regex(/^[0-9a-f]{64}$/i),
});

/** Key sorted JSON, so the signature does not depend on property order. */
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const parts = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalize(o[k])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Domain separated from every other use of BETTER_AUTH_SECRET. */
function signingKey(): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET).update("maya-checkout-v1").digest();
}

function signature(payload: unknown): Buffer {
  return createHmac("sha256", signingKey()).update(canonicalize(payload)).digest();
}

/** The metadata object stored on the Maya checkout. */
export function signCheckoutPayload(payload: CheckoutPayload): {
  v: 1;
  p: CheckoutPayload;
  sig: string;
} {
  return { v: 1, p: payload, sig: signature(payload).toString("hex") };
}

/** The payload when the signature is valid and the shape is right, else null. */
export function verifyCheckoutMetadata(metadata: unknown): CheckoutPayload | null {
  try {
    return verifyUnsafe(metadata);
  } catch {
    // e.g. absurdly nested metadata overflowing the stack: reject, never throw (a throw
    // would make the webhook answer 500 and Maya retry forever).
    return null;
  }
}

function verifyUnsafe(metadata: unknown): CheckoutPayload | null {
  const envelope = envelopeSchema.safeParse(metadata);
  if (!envelope.success) return null;
  const given = Buffer.from(envelope.data.sig, "hex");
  const expected = signature(envelope.data.p);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const payload = payloadSchema.safeParse(envelope.data.p);
  return payload.success ? payload.data : null;
}

// ------------------------------------------------------------ checkout click

const START_FAILED =
  "We could not start the Maya payment. Nothing was charged. Please try again.";

/**
 * Maya "Checkout" click: validate the cart read-only (same rules and error format
 * as createOrder), then create the Maya checkout with signed metadata. Writes no
 * rows. Returns where to send the customer. If this attempt already produced an
 * order (customer paid, then came back), points at that order instead of creating
 * a second checkout.
 */
export async function prepareMayaCheckout(
  db: Database,
  actor: OrderCustomer,
  rawInput: CreateOrderInput,
  config: OrderConfig,
  provider: PaymentProvider,
): Promise<{ redirectUrl: string; reference: string }> {
  if (actor.status !== "active") throw new ForbiddenError("This account has been deactivated.");
  assertShippingFee(config);
  const input = parseOrderInput(rawInput);
  if (input.paymentMethod !== "maya") {
    throw new ValidationError(undefined, { paymentMethod: "Choose a payment method." });
  }

  const existing = await findOrderByIdempotencyKey(db, actor.id, input.idempotencyKey);
  if (existing) return { redirectUrl: `/checkout/success?order=${existing.id}`, reference: existing.id };

  const rows = await getActiveProductsByIds(
    db,
    input.items.map((i) => i.productId),
  );
  const priced = priceOrderLines(
    new Map(rows.map((p) => [p.id, p])),
    input.items,
    config.shippingFeeCents,
  );

  const reference = randomUUID();
  const payload: CheckoutPayload = {
    ref: reference,
    uid: actor.id,
    key: input.idempotencyKey,
    email: input.contactEmail,
    ship: input.shipping,
    ...(input.notes ? { notes: input.notes } : {}),
    pm: "maya",
    items: priced.lines.map((l) => ({ id: l.product.id, qty: l.quantity, cents: l.unitCents })),
    fee: config.shippingFeeCents,
    total: priced.totalCents,
    iat: Date.now(),
  };

  try {
    const session = await provider.createCheckoutSession({
      id: reference,
      contactEmail: input.contactEmail,
      shippingFeeCents: config.shippingFeeCents,
      items: priced.lines.map((l) => ({
        name: l.product.name,
        image: l.product.image,
        unitPriceCents: l.unitCents,
        quantity: l.quantity,
      })),
      metadata: signCheckoutPayload(payload),
      redirectPaths: {
        success: `/checkout/success?order=${reference}`,
        failure: "/checkout?payment=failed",
        cancel: "/checkout?payment=cancelled",
      },
    });
    return { redirectUrl: session.url, reference };
  } catch (err) {
    console.error("[checkout] could not start Maya checkout", { reference }, err);
    throw new ConflictError(START_FAILED);
  }
}

// ------------------------------------------------------------------ finalize

export type MayaFinalizeResult = MayaReconcileResult & {
  /** True when this call deducted stock (catalog caches must be invalidated). */
  stockDeducted: boolean;
  /** The order that holds this payment, when there is one. */
  orderId?: string;
};

const result = (
  outcome: MayaReconcileOutcome,
  extra: Partial<Omit<MayaFinalizeResult, "outcome">> = {},
): MayaFinalizeResult => ({ ...NO_CHANGE(outcome), stockDeducted: false, ...extra });

/**
 * The ONE trusted way a Maya payment becomes an order. Called by the webhook, the
 * success-page sync and anything else that learns a reference may be paid; callers
 * only pass the reference, never a state.
 *
 *  - Order already exists (legacy unpaid Maya orders, or already finalized):
 *    delegates to reconcileMayaPayment.
 *  - No order: asks Maya (secret key) for the payment. Only `paid` continues; open,
 *    failed and expired write nothing. For a paid one, the checkout's signed
 *    metadata is verified (signature, reference, amount, PHP) and then, in ONE
 *    transaction, the order + items + history are created and stock deducted
 *    (status processing). If an item sold out or vanished meanwhile, the order is
 *    recorded as cancelled + paid with no stock change and a note for an admin to
 *    refund. Stock never goes negative.
 *  - Idempotent and race-safe: product row locks serialize finalizers, and the
 *    insert tolerates any unique conflict. A second paid checkout for the same
 *    attempt creates no order; it adds a refund note to the existing one.
 * A Maya network/API error throws; the caller decides how to surface it.
 */
export async function finalizeMayaCheckout(
  db: Database,
  reference: string,
  provider: PaymentProvider | null = getPaymentProvider(),
  options: { recheckSettled?: boolean } = {},
): Promise<MayaFinalizeResult> {
  if (!provider) return result("ignored");

  if (await getOrderById(db, reference)) {
    const r = await reconcileMayaPayment(db, reference, provider, options);
    return { ...r, stockDeducted: false, orderId: reference };
  }

  // No order yet (the reference has no age to judge, so "no payment" is just "open").
  const state = await provider.getPaymentState({ id: reference, createdAt: new Date() });
  if (state.status !== "paid") return result(state.status);

  // Maya may hold several paid payments for one reference (a stranger can reuse it with
  // the public key): use the first whose checkout carries OUR valid signature.
  const candidates =
    state.paidPayments ??
    (state.paymentId
      ? [{ id: state.paymentId, amountCents: state.amountCents, currency: state.currency }]
      : []);
  let found: { checkoutId: string; payload: CheckoutPayload } | null = null;
  let amountMismatch = false;
  for (const candidate of candidates) {
    const checkout = await provider.getCheckout(candidate.id);
    if (!checkout || checkout.referenceNumber !== reference) continue;
    const verified = verifyCheckoutMetadata(checkout.metadata);
    if (!verified || verified.ref !== reference) continue;
    const sum = verified.items.reduce((acc, i) => acc + i.cents * i.qty, 0);
    if (verified.fee + sum !== verified.total) continue;
    if (candidate.amountCents !== verified.total || candidate.currency.toUpperCase() !== PAYMENT_CURRENCY) {
      amountMismatch = true;
      continue;
    }
    found = { checkoutId: checkout.checkoutId, payload: verified };
    break;
  }
  if (!found) {
    console.error(
      amountMismatch
        ? "[maya] amount/currency mismatch, nothing created"
        : "[maya] paid checkout has missing, forged or inconsistent metadata; nothing created",
      { reference, paymentIds: candidates.map((c) => c.id) },
    );
    return result(amountMismatch ? "amount_mismatch" : "invalid");
  }
  const { payload } = found;
  const itemsCents = payload.items.reduce((acc, i) => acc + i.cents * i.qty, 0);
  const checkoutId = found.checkoutId;
  const subtotalCents = itemsCents;

  const finalized = await db.transaction(async (tx): Promise<MayaFinalizeResult> => {
    const locked = await lockProducts(
      tx,
      payload.items.map((i) => i.id),
    );
    // A concurrent finalizer (webhook + success page) may have committed meanwhile.
    if (await getOrderById(tx, reference)) return result("already_paid", { orderId: reference });

    const byId = new Map(locked.map((p) => [p.id, p]));
    const missing = payload.items.filter((i) => !byId.has(i.id));
    const short = payload.items.filter((i) => {
      const p = byId.get(i.id);
      return p !== undefined && p.stock < i.qty;
    });
    const fulfillable = missing.length === 0 && short.length === 0;

    const order = await insertOrderIfAbsent(tx, {
      id: reference,
      userId: payload.uid,
      contactEmail: payload.email,
      status: fulfillable ? "processing" : "cancelled",
      paymentStatus: "paid",
      paymentMethod: "maya",
      mayaCheckoutId: checkoutId,
      subtotal: fromCents(subtotalCents),
      shippingFee: fromCents(payload.fee),
      discountAmount: fromCents(0),
      totalAmount: fromCents(payload.total),
      shippingName: payload.ship.name,
      shippingPhone: payload.ship.phone,
      shippingAddress: payload.ship.address,
      notes: payload.notes ?? null,
      stockDeducted: fulfillable,
      idempotencyKey: payload.key,
    });

    if (!order) {
      if (await getOrderById(tx, reference)) return result("already_paid", { orderId: reference });
      const winner = await findOrderByIdempotencyKey(tx, payload.uid, payload.key);
      if (!winner) throw new ConflictError(); // some other unique conflict: fail loudly, Maya retries
      // The customer paid a second checkout of the same attempt: no second order.
      await lockOrder(tx, winner.id);
      console.error("[maya] second paid checkout for an existing order; refund needed", {
        orderId: winner.id,
        reference,
      });
      const note = `Maya reported a paid checkout (reference ${reference}) from the same checkout attempt as this order, so no separate order was created; an admin must refund that payment.`;
      if (await hasHistoryNote(tx, winner.id, note)) {
        return result("duplicate_checkout", { orderId: winner.id });
      }
      await insertHistory(tx, {
        orderId: winner.id,
        status: winner.status as OrderStatus,
        note,
        changedBy: null,
      });
      return result("duplicate_checkout", { changed: true, orderId: winner.id });
    }

    await insertOrderItems(
      tx,
      payload.items
        .filter((i) => byId.has(i.id))
        .map((i) => {
          const p = byId.get(i.id)!;
          return {
            orderId: order.id,
            productId: p.id,
            productName: p.name,
            productImage: p.image,
            unitPrice: fromCents(i.cents),
            quantity: i.qty,
            lineTotal: fromCents(i.cents * i.qty),
          };
        }),
    );

    // Same transaction time for every row, so order the history explicitly.
    const t0 = Date.now();
    await insertHistory(tx, {
      orderId: order.id,
      status: "pending",
      note: "Order placed.",
      changedBy: payload.uid,
      createdAt: new Date(t0),
    });

    if (fulfillable) {
      // Rows are locked (id order): these can't fail unless a bug slipped in, and the
      // guard keeps stock non-negative regardless (NFR-06).
      for (const i of [...payload.items].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        if (!(await decrementStock(tx, i.id, i.qty))) {
          throw new Error(`Stock decrement failed for a locked product (${i.id})`);
        }
      }
      await insertHistory(tx, {
        orderId: order.id,
        status: "processing",
        note: "Payment confirmed by Maya; order is now being processed.",
        changedBy: null,
        createdAt: new Date(t0 + 1),
      });
    } else {
      const why =
        missing.length > 0
          ? "some items are no longer available"
          : "some items sold out before the payment was received";
      console.warn("[maya] paid checkout could not be fulfilled; recorded as cancelled + paid", {
        orderId: order.id,
      });
      await insertHistory(tx, {
        orderId: order.id,
        status: "cancelled",
        note: `Payment confirmed by Maya, but ${why}. The order was cancelled and no stock was deducted; an admin must refund the payment.`,
        changedBy: null,
        createdAt: new Date(t0 + 1),
      });
    }
    await addDuplicatePaymentNote(tx, order, state.paidCount ?? 1);

    return result(fulfillable ? "paid" : "sold_out", {
      changed: true,
      stockDeducted: fulfillable,
      orderId: order.id,
    });
  });
  // After commit. Only the finalizer whose insert created the order reports "paid" or
  // "sold_out" with changed set; a racing finalizer got "already_paid" and stays silent.
  if (finalized.changed && finalized.orderId) {
    if (finalized.outcome === "paid") {
      await notifyOrderEvent(db, { kind: "paid", orderId: finalized.orderId });
    } else if (finalized.outcome === "sold_out") {
      await notifyOrderEvent(db, {
        kind: "cancelled",
        orderId: finalized.orderId,
        reason: "Some items sold out before your payment was received.",
      });
    }
  }
  return finalized;
}
