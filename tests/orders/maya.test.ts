// Payment: payment status is separate from order status; only a Maya state that the
// SERVER fetched with the secret key (or an admin) marks an order paid (ORD-11, ORD-12, D4, D6).
// Maya webhooks are unsigned: the body is only a hint to find the order.
// PGlite is single-connection, so "concurrent" calls are serialized by the driver and
// prove the idempotency guards, not lock races.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders, products } from "@/lib/db/schema";
import {
  createOrder,
  markOrderPaidByMaya,
  reconcileMayaPayment,
  cancelOrder,
} from "@/features/orders/services/order-service";
import type { CheckoutDetails, PaymentProvider, PaymentState } from "@/features/payments/types";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { auditRows } from "../helpers/audit";
import { asDb, getOrder, historyOf, makeLegacyCod, orderInput, stockOf } from "../helpers/orders";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  env: {
    MAYA_WEBHOOK_ALLOWED_IPS: undefined as string | undefined,
  },
  provider: null as unknown,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));
vi.mock("next/cache", () => ({ revalidateTag: h.revalidateTag, revalidatePath: h.revalidatePath }));
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => h.provider, PAYMENT_CURRENCY: "PHP" }));

import { POST } from "@/app/api/maya/webhook/route";

let db: TestDb;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  h.db = db;
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  h.revalidateTag.mockClear();
  h.revalidatePath.mockClear();
  h.env.MAYA_WEBHOOK_ALLOWED_IPS = undefined;
  h.provider = null;
});

let checkoutCounter = 0;

/** A maya order: 2 x 50.00 = 100.00 total (10000 cents), stock deducted by createOrder. */
async function mayaOrder(over: { orderStock?: number; method?: "maya" | "cod"; checkout?: boolean } = {}) {
  const customer = await insertUser(db);
  const product = await insertProduct(db, { amount: "50.00", stock: over.orderStock ?? 10 });
  const placed = await createOrder(
    asDb(db),
    customer,
    orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: "maya" }),
    { shippingFeeCents: 0 },
  );
  if (over.method === "cod") await makeLegacyCod(db, placed.orderId);
  if (over.checkout !== false) {
    await db
      .update(orders)
      .set({ mayaCheckoutId: `co_test_${++checkoutCounter}`, mayaCheckoutUrl: "https://pay.example/co" })
      .where(eq(orders.id, placed.orderId));
  }
  return { customer, product, orderId: placed.orderId };
}

function stub(state: PaymentState | (() => PaymentState | Promise<PaymentState>)) {
  return {
    name: "maya" as const,
    createCheckoutSession: vi.fn(),
    getPaymentState: vi.fn(async () => (typeof state === "function" ? state() : state)),
    getPaymentReference: vi.fn(async (): Promise<string | null> => null),
    getCheckout: vi.fn(async (): Promise<CheckoutDetails | null> => null),
  } satisfies PaymentProvider & Record<string, unknown>;
}
const paidState = (amountCents = 10000, currency = "PHP"): PaymentState => ({ status: "paid", amountCents, currency });

describe("markOrderPaidByMaya (ORD-11, ORD-12)", () => {
  it("marks an unpaid maya order paid and moves pending to processing (D16); history written by system", async () => {
    const o = await mayaOrder();
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("paid");
    const row = await getOrder(db, o.orderId);
    expect(row.paymentStatus).toBe("paid");
    expect(row.status).toBe("processing");
    const hist = await historyOf(db, o.orderId);
    expect(hist).toHaveLength(2);
    const sys = hist.find((x) => x.changedBy === null);
    expect(sys?.status).toBe("processing");
    expect(sys?.note).toBe("Payment confirmed by Maya; order is now being processed.");
  });

  it("currency comparison is case-insensitive", async () => {
    const o = await mayaOrder();
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "php" })).toBe("paid");
  });

  it.each([
    ["amount too low", 9999, "PHP"],
    ["amount too high", 10001, "PHP"],
    ["amount NaN", Number.NaN, "PHP"],
    ["currency mismatch", 10000, "USD"],
    ["currency empty", 10000, ""],
  ] as const)("%s -> amount_mismatch, order NOT paid", async (_n, amountCents, currency) => {
    const o = await mayaOrder();
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents, currency })).toBe("amount_mismatch");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
    expect(await historyOf(db, o.orderId)).toHaveLength(1);
  });

  it("is idempotent: a duplicate changes nothing and adds no history", async () => {
    const o = await mayaOrder();
    const ev = { orderId: o.orderId, amountCents: 10000, currency: "PHP" };
    await markOrderPaidByMaya(asDb(db), ev);
    expect(await markOrderPaidByMaya(asDb(db), ev)).toBe("already_paid");
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("parallel duplicates produce exactly one payment transition", async () => {
    const o = await mayaOrder();
    const ev = { orderId: o.orderId, amountCents: 10000, currency: "PHP" };
    const rs = await Promise.all([1, 2, 3].map(() => markOrderPaidByMaya(asDb(db), ev)));
    expect(rs.filter((r) => r === "paid")).toHaveLength(1);
    expect(rs.filter((r) => r === "already_paid")).toHaveLength(2);
  });

  it("an unknown order id is ignored", async () => {
    expect(
      await markOrderPaidByMaya(asDb(db), {
        orderId: "33333333-3333-4333-8333-333333333333",
        amountCents: 10000,
        currency: "PHP",
      }),
    ).toBe("ignored");
  });

  it("a COD order is never marked paid by Maya", async () => {
    const o = await mayaOrder({ method: "cod" });
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("ignored");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a maya order that never got a checkout id still records payment (lookup is by order id)", async () => {
    const o = await mayaOrder({ checkout: false });
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("paid");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("payment on a cancelled maya order without a checkout id is recorded with the refund note and no restock", async () => {
    const o = await mayaOrder({ checkout: false, orderStock: 10 });
    await cancelOrder(asDb(db), { id: o.customer.id, role: "customer", status: "active" }, o.orderId, {});
    expect(await stockOf(db, o.product.id)).toBe(10);
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("paid");
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
    expect((await historyOf(db, o.orderId)).at(-1)?.note).toMatch(/refund/i);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("a failed payment can later be marked paid", async () => {
    const o = await mayaOrder();
    await db.update(orders).set({ paymentStatus: "failed" }).where(eq(orders.id, o.orderId));
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("paid");
  });

  it.each(["refunded", "partially_refunded"] as const)("a %s order is not re-marked paid", async (ps) => {
    const o = await mayaOrder();
    await db.update(orders).set({ paymentStatus: ps }).where(eq(orders.id, o.orderId));
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("already_paid");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe(ps);
  });

  it("payment arriving after cancellation is recorded with a refund note and does not restock or un-cancel", async () => {
    const o = await mayaOrder();
    await db.update(orders).set({ status: "cancelled", stockRestoredAt: new Date() }).where(eq(orders.id, o.orderId));
    await db.update(products).set({ stock: 10 }).where(eq(products.id, o.product.id)); // as restored
    expect(await markOrderPaidByMaya(asDb(db), { orderId: o.orderId, amountCents: 10000, currency: "PHP" })).toBe("paid");
    const row = await getOrder(db, o.orderId);
    expect(row.status).toBe("cancelled");
    expect(row.paymentStatus).toBe("paid");
    expect((await historyOf(db, o.orderId)).at(-1)?.note).toMatch(/refund/i);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });
});

const DUP_NOTE = (n: number) =>
  `Maya reported ${n} successful payments for this order; an admin must refund the extra payment(s).`;
const paidN = (paidCount: number): PaymentState => ({ status: "paid", amountCents: 10000, currency: "PHP", paidCount });
const notesOf = async (id: string) => (await historyOf(db, id)).map((x) => x.note);

describe("double payment flagging (ORD-11, ORD-12)", () => {
  it("first payment with paidCount 2: marked paid and the duplicate note is added in the same tx", async () => {
    const o = await mayaOrder();
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(2)));
    expect(r).toEqual({ outcome: "paid", changed: true, stockRestored: false });
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
    const notes = await notesOf(o.orderId);
    expect(notes).toContain(DUP_NOTE(2));
    expect(notes.filter((n) => /Payment confirmed by Maya/.test(n ?? ""))).toHaveLength(1);
  });

  it("first payment with paidCount 1 adds no duplicate note", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(1)));
    expect((await notesOf(o.orderId)).some((n) => /successful payments/.test(n ?? ""))).toBe(false);
  });

  it("already paid without recheckSettled: settled and the provider is not called", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(1)));
    const p = stub(paidN(2));
    expect((await reconcileMayaPayment(asDb(db), o.orderId, p)).outcome).toBe("settled");
    expect(p.getPaymentState).not.toHaveBeenCalled();
    expect(await notesOf(o.orderId)).not.toContain(DUP_NOTE(2));
  });

  it("recheckSettled + paidCount 2: duplicate_payment, one note, no status/stock change, no audit row; repeat is settled", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(1)));
    const before = await getOrder(db, o.orderId);
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(2)), { recheckSettled: true });
    expect(r).toEqual({ outcome: "duplicate_payment", changed: true, stockRestored: false });
    const after = await getOrder(db, o.orderId);
    expect(after).toMatchObject({ status: before.status, paymentStatus: "paid" });
    expect(await stockOf(db, o.product.id)).toBe(8);
    expect((await notesOf(o.orderId)).filter((n) => n === DUP_NOTE(2))).toHaveLength(1);
    expect(await auditRows(db)).toHaveLength(0);
    const again = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(2)), { recheckSettled: true });
    expect(again).toEqual({ outcome: "settled", changed: false, stockRestored: false });
    expect((await notesOf(o.orderId)).filter((n) => n === DUP_NOTE(2))).toHaveLength(1);
  });

  it("a later paidCount 3 adds a new note for 3", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(2)));
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(2)), { recheckSettled: true });
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(3)), { recheckSettled: true });
    expect(r.outcome).toBe("duplicate_payment");
    const notes = await notesOf(o.orderId);
    expect(notes.filter((n) => n === DUP_NOTE(2))).toHaveLength(1);
    expect(notes.filter((n) => n === DUP_NOTE(3))).toHaveLength(1);
  });

  it("recheckSettled with paidCount 1 (or no paidCount): settled, no note", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(1)));
    expect((await reconcileMayaPayment(asDb(db), o.orderId, stub(paidN(1)), { recheckSettled: true })).outcome).toBe("settled");
    expect((await reconcileMayaPayment(asDb(db), o.orderId, stub(paidState()), { recheckSettled: true })).outcome).toBe("settled");
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("recheckSettled on a refunded order does not ask Maya", async () => {
    const o = await mayaOrder();
    await db.update(orders).set({ paymentStatus: "refunded" }).where(eq(orders.id, o.orderId));
    const p = stub(paidN(2));
    expect((await reconcileMayaPayment(asDb(db), o.orderId, p, { recheckSettled: true })).outcome).toBe("settled");
    expect(p.getPaymentState).not.toHaveBeenCalled();
  });

  it("webhook for an already-paid order with paidCount 2 adds the note and revalidates; a duplicate webhook adds nothing", async () => {
    const o = await mayaOrder();
    h.provider = stub(paidN(1));
    await POST(hook({ requestReferenceNumber: o.orderId }));
    h.revalidatePath.mockClear();
    h.provider = stub(paidN(2));
    const res = await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(await res.json()).toMatchObject({ note: "duplicate_payment" });
    expect(await notesOf(o.orderId)).toContain(DUP_NOTE(2));
    expect(h.revalidatePath.mock.calls.map((x) => x[0])).toEqual(
      expect.arrayContaining(["/orders", `/orders/${o.orderId}`, "/admin/orders", "/admin"]),
    );
    h.revalidatePath.mockClear();
    const dup = await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(await dup.json()).toMatchObject({ note: "settled" });
    expect((await notesOf(o.orderId)).filter((n) => n === DUP_NOTE(2))).toHaveLength(1);
    expect(h.revalidatePath).not.toHaveBeenCalled();
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "processing", paymentStatus: "paid" });
  });
});

describe("reconcileMayaPayment (ORD-11, ORD-12, INV-06/07, D6)", () => {
  it("paid -> payment_status paid and pending moves to processing with system history; stock untouched", async () => {
    const o = await mayaOrder();
    const p = stub(paidState());
    const r = await reconcileMayaPayment(asDb(db), o.orderId, p);
    expect(r).toEqual({ outcome: "paid", changed: true, stockRestored: false });
    const row = await getOrder(db, o.orderId);
    expect(row).toMatchObject({ paymentStatus: "paid", status: "processing" });
    expect(await stockOf(db, o.product.id)).toBe(8);
    expect((await historyOf(db, o.orderId)).some((x) => x.changedBy === null && /Maya/.test(x.note ?? ""))).toBe(true);
  });

  it("asks the provider with the order id and its creation time (the only inputs Maya needs)", async () => {
    const o = await mayaOrder();
    const p = stub({ status: "open" });
    await reconcileMayaPayment(asDb(db), o.orderId, p);
    expect(p.getPaymentState).toHaveBeenCalledTimes(1);
    expect(p.getPaymentState).toHaveBeenCalledWith({ id: o.orderId, createdAt: (await getOrder(db, o.orderId)).createdAt });
  });

  it.each([
    ["amount too low", paidState(100)],
    ["amount too high", paidState(10001)],
    ["NaN amount", paidState(Number.NaN)],
    ["wrong currency", paidState(10000, "USD")],
    ["empty currency", paidState(10000, "")],
  ])("%s -> amount_mismatch, order NOT paid, logged", async (_n, state) => {
    const o = await mayaOrder();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(state));
    expect(r).toEqual({ outcome: "amount_mismatch", changed: false, stockRestored: false });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    const row = await getOrder(db, o.orderId);
    expect(row.paymentStatus).toBe("unpaid");
    expect(row.status).toBe("pending");
    expect(await historyOf(db, o.orderId)).toHaveLength(1);
  });

  it("failed -> order cancelled, restocked once, payment_status failed, system history", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    expect(await stockOf(db, o.product.id)).toBe(8);
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub({ status: "failed" }));
    expect(r).toEqual({ outcome: "failed", changed: true, stockRestored: true });
    const row = await getOrder(db, o.orderId);
    expect(row).toMatchObject({ status: "cancelled", paymentStatus: "failed" });
    expect(row.stockRestoredAt).not.toBeNull();
    expect(await stockOf(db, o.product.id)).toBe(10);
    const c = (await historyOf(db, o.orderId)).find((x) => x.status === "cancelled");
    expect(c?.changedBy).toBeNull();
    expect(c?.note).toMatch(/failed/i);
  });

  it("expired -> order cancelled and restocked; payment status stays unpaid", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub({ status: "expired" }));
    expect(r).toEqual({ outcome: "expired", changed: true, stockRestored: true });
    const row = await getOrder(db, o.orderId);
    expect(row).toMatchObject({ status: "cancelled", paymentStatus: "unpaid" });
    expect(await stockOf(db, o.product.id)).toBe(10);
    const c = (await historyOf(db, o.orderId)).find((x) => x.status === "cancelled");
    expect(c?.changedBy).toBeNull();
    expect(c?.note).toMatch(/expired/i);
  });

  it("open -> nothing changes", async () => {
    const o = await mayaOrder();
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub({ status: "open" }));
    expect(r).toEqual({ outcome: "open", changed: false, stockRestored: false });
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "pending", paymentStatus: "unpaid" });
    expect(await stockOf(db, o.product.id)).toBe(8);
    expect(await historyOf(db, o.orderId)).toHaveLength(1);
  });

  it("is idempotent: failed/expired twice never restocks twice", async () => {
    for (const state of ["failed", "expired"] as const) {
      const o = await mayaOrder({ orderStock: 10 });
      const p = stub({ status: state });
      await reconcileMayaPayment(asDb(db), o.orderId, p);
      expect(await stockOf(db, o.product.id)).toBe(10);
      // Second run: the order is cancelled; a failed payment is still "failed" (not settled) so Maya is asked again.
      const again = await reconcileMayaPayment(asDb(db), o.orderId, p);
      expect(again.stockRestored).toBe(false);
      expect(again.changed).toBe(false);
      expect(await stockOf(db, o.product.id)).toBe(10);
      expect(await historyOf(db, o.orderId)).toHaveLength(2);
    }
  });

  it("parallel failed reconciliations restock exactly once", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    const rs = await Promise.all([1, 2, 3].map(() => reconcileMayaPayment(asDb(db), o.orderId, stub({ status: "failed" }))));
    expect(rs.filter((r) => r.stockRestored)).toHaveLength(1);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("paid twice -> second is 'settled' (Maya is not asked again) and adds no history", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, stub(paidState()));
    const p2 = stub(paidState());
    const r = await reconcileMayaPayment(asDb(db), o.orderId, p2);
    expect(r).toEqual({ outcome: "settled", changed: false, stockRestored: false });
    expect(p2.getPaymentState).not.toHaveBeenCalled();
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it.each(["refunded", "partially_refunded"] as const)("a %s order is settled", async (ps) => {
    const o = await mayaOrder();
    await db.update(orders).set({ paymentStatus: ps }).where(eq(orders.id, o.orderId));
    const p = stub(paidState());
    expect((await reconcileMayaPayment(asDb(db), o.orderId, p)).outcome).toBe("settled");
    expect(p.getPaymentState).not.toHaveBeenCalled();
  });

  it("paid after the order was cancelled -> paid with the refund note; no restock, still cancelled", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    await cancelOrder(asDb(db), { id: o.customer.id, role: "customer", status: "active" }, o.orderId, {});
    expect(await stockOf(db, o.product.id)).toBe(10);
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidState()));
    expect(r).toEqual({ outcome: "paid", changed: true, stockRestored: false });
    const row = await getOrder(db, o.orderId);
    expect(row).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
    expect((await historyOf(db, o.orderId)).at(-1)?.note).toMatch(/refund/i);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("a failed payment status can still be reconciled to paid", async () => {
    const o = await mayaOrder();
    await db.update(orders).set({ paymentStatus: "failed" }).where(eq(orders.id, o.orderId));
    expect((await reconcileMayaPayment(asDb(db), o.orderId, stub(paidState()))).outcome).toBe("paid");
  });

  it("failed/expired is ignored (no cancel) when the order moved past pending meanwhile", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, o.orderId));
    for (const status of ["failed", "expired"] as const) {
      expect(await reconcileMayaPayment(asDb(db), o.orderId, stub({ status }))).toEqual({
        outcome: "ignored",
        changed: false,
        stockRestored: false,
      });
    }
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "processing", paymentStatus: "unpaid" });
    expect(await stockOf(db, o.product.id)).toBe(8);
  });

  it("a cancelled order stays cancelled when Maya reports expired later (no second restock)", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    await cancelOrder(asDb(db), { id: o.customer.id, role: "customer", status: "active" }, o.orderId, {});
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub({ status: "expired" }));
    expect(r.stockRestored).toBe(false);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("a non-maya order is ignored and the provider is never asked", async () => {
    const o = await mayaOrder({ method: "cod" });
    const p = stub(paidState());
    expect(await reconcileMayaPayment(asDb(db), o.orderId, p)).toEqual({ outcome: "ignored", changed: false, stockRestored: false });
    expect(p.getPaymentState).not.toHaveBeenCalled();
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a maya order without a checkout id is reconciled (paid is recorded)", async () => {
    const o = await mayaOrder({ checkout: false });
    const p = stub(paidState());
    expect((await reconcileMayaPayment(asDb(db), o.orderId, p)).outcome).toBe("paid");
    expect(p.getPaymentState).toHaveBeenCalledTimes(1);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("a cancelled maya order without a checkout id: paid is recorded with the refund note, no restock", async () => {
    const o = await mayaOrder({ checkout: false, orderStock: 10 });
    await cancelOrder(asDb(db), { id: o.customer.id, role: "customer", status: "active" }, o.orderId, {});
    const r = await reconcileMayaPayment(asDb(db), o.orderId, stub(paidState()));
    expect(r).toEqual({ outcome: "paid", changed: true, stockRestored: false });
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
    expect((await historyOf(db, o.orderId)).at(-1)?.note).toMatch(/refund/i);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("an unknown order and a null provider are ignored", async () => {
    expect(
      (await reconcileMayaPayment(asDb(db), "33333333-3333-4333-8333-333333333333", stub(paidState()))).outcome,
    ).toBe("ignored");
    const o = await mayaOrder();
    expect((await reconcileMayaPayment(asDb(db), o.orderId, null)).outcome).toBe("ignored");
  });

  it("a provider/network error propagates and changes nothing", async () => {
    const o = await mayaOrder();
    const p = stub(() => {
      throw new Error("maya down");
    });
    await expect(reconcileMayaPayment(asDb(db), o.orderId, p)).rejects.toThrow("maya down");
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "pending", paymentStatus: "unpaid" });
    expect(await stockOf(db, o.product.id)).toBe(8);
  });

  it("system reconciliation writes no admin audit rows (AUDIT-01)", async () => {
    const paid = await mayaOrder();
    const failed = await mayaOrder();
    const expired = await mayaOrder();
    await reconcileMayaPayment(asDb(db), paid.orderId, stub(paidState()));
    await reconcileMayaPayment(asDb(db), failed.orderId, stub({ status: "failed" }));
    await reconcileMayaPayment(asDb(db), expired.orderId, stub({ status: "expired" }));
    expect(await auditRows(db)).toHaveLength(0);
  });
});

// -------------------------------------------------------------- route handler

const UUID = "44444444-4444-4444-8444-444444444444";

function hook(body: unknown, headers: Record<string, string> = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://localhost/api/maya/webhook", { method: "POST", body: raw, headers });
}

describe("maya webhook route (ORD-12, D4)", () => {
  it("404 when Maya is disabled (no provider)", async () => {
    h.provider = null;
    expect((await POST(hook({ requestReferenceNumber: UUID }))).status).toBe(404);
  });

  it("403 for an IP not on MAYA_WEBHOOK_ALLOWED_IPS, and the provider is never asked", async () => {
    const p = stub({ status: "open" });
    h.provider = p;
    h.env.MAYA_WEBHOOK_ALLOWED_IPS = "203.0.113.1, 203.0.113.2";
    const res = await POST(hook({ requestReferenceNumber: UUID }, { "x-forwarded-for": "198.51.100.9" }));
    expect(res.status).toBe(403);
    expect(p.getPaymentState).not.toHaveBeenCalled();
    // No forwarded header at all also fails closed when an allow list is set.
    expect((await POST(hook({ requestReferenceNumber: UUID }))).status).toBe(403);
  });

  it("an allow-listed IP is accepted; with no allow list any IP is accepted", async () => {
    h.provider = stub({ status: "open" });
    h.env.MAYA_WEBHOOK_ALLOWED_IPS = "203.0.113.1, 203.0.113.2";
    expect((await POST(hook({ requestReferenceNumber: UUID }, { "x-forwarded-for": "203.0.113.2" }))).status).toBe(200);
    h.env.MAYA_WEBHOOK_ALLOWED_IPS = undefined;
    expect((await POST(hook({ requestReferenceNumber: UUID }, { "x-forwarded-for": "198.51.100.9" }))).status).toBe(200);
  });

  it("400 for invalid JSON", async () => {
    h.provider = stub({ status: "open" });
    expect((await POST(hook("{not json"))).status).toBe(400);
  });

  it("413 for a body over 64 KB", async () => {
    h.provider = stub({ status: "open" });
    const res = await POST(hook(JSON.stringify({ requestReferenceNumber: UUID, pad: "x".repeat(65 * 1024) })));
    expect(res.status).toBe(413);
  });

  it.each([
    ["a non-UUID reference", { requestReferenceNumber: "not-a-uuid" }],
    ["no reference at all", {}],
    ["a JSON null body", null],
    ["a JSON array body", []],
    ["a payment id with illegal characters", { id: "../../x?y" }],
  ])("200 'no order reference' for %s, without calling Maya", async (_n, body) => {
    const p = stub({ status: "open" });
    h.provider = p;
    const res = await POST(hook(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, note: "no order reference" });
    expect(p.getPaymentState).not.toHaveBeenCalled();
    expect(p.getPaymentReference).not.toHaveBeenCalled();
  });

  it("200 for an unknown reference that Maya reports open: nothing is written", async () => {
    h.provider = stub({ status: "open" });
    const res = await POST(hook({ requestReferenceNumber: UUID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ note: "open" });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("200 'invalid' for an unknown reference Maya reports paid but whose checkout has no signed metadata", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.provider = stub({ status: "paid", amountCents: 10000, currency: "PHP", paymentId: "co_x" });
    const res = await POST(hook({ requestReferenceNumber: UUID }));
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ note: "invalid" });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("the body status is only a hint: a body claiming PAYMENT_SUCCESS does NOT mark paid when Maya says open", async () => {
    const o = await mayaOrder();
    const p = stub({ status: "open" });
    h.provider = p;
    const res = await POST(
      hook({ requestReferenceNumber: o.orderId, status: "PAYMENT_SUCCESS", isPaid: true, amount: 100, currency: "PHP" }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ note: "open" });
    expect(p.getPaymentState).toHaveBeenCalledTimes(1);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a body claiming failure does NOT cancel when Maya says paid; the paid state wins", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    h.provider = stub(paidState());
    const res = await POST(hook({ requestReferenceNumber: o.orderId, status: "PAYMENT_FAILED" }));
    expect(await res.json()).toMatchObject({ note: "paid" });
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "processing", paymentStatus: "paid" });
    expect(await stockOf(db, o.product.id)).toBe(8);
  });

  it("marks the order paid when the re-fetched Maya state is paid", async () => {
    const o = await mayaOrder();
    h.provider = stub(paidState());
    const res = await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, note: "paid" });
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
    const paths = h.revalidatePath.mock.calls.map((x) => x[0]);
    expect(paths).toEqual(expect.arrayContaining(["/orders", `/orders/${o.orderId}`, "/admin/orders", "/admin"]));
  });

  it("does not revalidate pages when nothing changed (open, duplicate, mismatch, unknown order)", async () => {
    const o = await mayaOrder();
    h.provider = stub({ status: "open" });
    await POST(hook({ requestReferenceNumber: o.orderId }));
    h.provider = stub(paidState());
    await POST(hook({ requestReferenceNumber: o.orderId })); // changes -> revalidates
    h.revalidatePath.mockClear();
    await POST(hook({ requestReferenceNumber: o.orderId })); // settled
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const o2 = await mayaOrder();
    h.provider = stub(paidState(1));
    await POST(hook({ requestReferenceNumber: o2.orderId })); // mismatch
    spy.mockRestore();
    await POST(hook({ requestReferenceNumber: UUID })); // unknown
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it("a tampered amount in Maya's state is not marked paid (amount_mismatch, still 200)", async () => {
    const o = await mayaOrder();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.provider = stub(paidState(100));
    const res = await POST(hook({ requestReferenceNumber: o.orderId }));
    spy.mockRestore();
    expect(await res.json()).toMatchObject({ note: "amount_mismatch" });
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("resolves the order through getPaymentReference when only a payment id is sent", async () => {
    const o = await mayaOrder();
    const p = stub(paidState());
    p.getPaymentReference.mockResolvedValue(o.orderId);
    h.provider = p;
    const res = await POST(hook({ id: "pay_abc-123", requestReferenceNumber: "garbage" }));
    expect(res.status).toBe(200);
    expect(p.getPaymentReference).toHaveBeenCalledWith("pay_abc-123");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("a payment id that resolves to nothing (or a non-UUID) is 'no order reference'", async () => {
    const p = stub(paidState());
    p.getPaymentReference.mockResolvedValue(null);
    h.provider = p;
    expect(await (await POST(hook({ id: "pay_1" }))).json()).toMatchObject({ note: "no order reference" });
    p.getPaymentReference.mockResolvedValue("not-a-uuid");
    expect(await (await POST(hook({ id: "pay_1" }))).json()).toMatchObject({ note: "no order reference" });
    expect(p.getPaymentState).not.toHaveBeenCalled();
  });

  it("a duplicate delivery is idempotent", async () => {
    const o = await mayaOrder();
    h.provider = stub(paidState());
    await POST(hook({ requestReferenceNumber: o.orderId }));
    const again = await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(await again.json()).toMatchObject({ note: "settled" });
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("an expired state cancels, restocks and expires the product cache tags", async () => {
    const o = await mayaOrder({ orderStock: 10 });
    h.provider = stub({ status: "expired" });
    const res = await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ note: "expired" });
    expect(await stockOf(db, o.product.id)).toBe(10);
    expect(h.revalidateTag).toHaveBeenCalledWith(`product:${o.product.slug}`, { expire: 0 });
    // A repeat does not restock or revalidate again.
    h.revalidateTag.mockClear();
    await POST(hook({ requestReferenceNumber: o.orderId }));
    expect(await stockOf(db, o.product.id)).toBe(10);
    expect(h.revalidateTag).not.toHaveBeenCalled();
  });

  it("500 when Maya cannot be reached, so Maya retries; nothing changes", async () => {
    const o = await mayaOrder();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.provider = stub(() => {
      throw new Error("maya down");
    });
    const res = await POST(hook({ requestReferenceNumber: o.orderId }));
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/maya down/);
    expect(await getOrder(db, o.orderId)).toMatchObject({ status: "pending", paymentStatus: "unpaid" });
  });

  it("500 when resolving the payment id fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const p = stub({ status: "open" });
    p.getPaymentReference.mockRejectedValue(new Error("boom"));
    h.provider = p;
    expect((await POST(hook({ id: "pay_1" }))).status).toBe(500);
    spy.mockRestore();
  });
});
