// Payment: payment status is separate from order status; only a verified
// webhook (or an admin) marks an order paid (ORD-11, ORD-12, D4, D6).
// PGlite is single-connection, so "concurrent" webhook deliveries are
// serialized by the driver and prove idempotency guards, not lock races.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import StripeSdk from "stripe";
import { createTestDb } from "@/lib/db/testing";
import { orders, products } from "@/lib/db/schema";
import {
  cancelExpiredStripeOrder,
  createOrder,
  markOrderPaidByStripe,
  markOrderPaymentFailedByStripe,
} from "@/features/orders/services/order-service";
import { processStripeEvent } from "@/features/payments/webhook";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, orderInput, stockOf } from "../helpers/orders";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  env: {
    STRIPE_SECRET_KEY: "sk_test_dummy" as string | undefined,
    STRIPE_WEBHOOK_SECRET: "whsec_test_secret" as string | undefined,
    STRIPE_CURRENCY: "php",
  },
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));
vi.mock("next/cache", () => ({ revalidateTag: h.revalidateTag }));

import { POST } from "@/app/api/stripe/webhook/route";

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
  h.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  h.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
});

const CFG = { currency: "php" };
let sessionCounter = 0;

/** A stripe order: 2 x 50.00 = 100.00 total (10000 cents), stock deducted by createOrder. */
async function stripeOrder(over: { orderStock?: number; method?: "stripe" | "cod" } = {}) {
  const customer = await insertUser(db);
  const product = await insertProduct(db, { amount: "50.00", stock: over.orderStock ?? 10 });
  const placed = await createOrder(
    asDb(db),
    customer,
    orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: over.method ?? "stripe" }),
    { shippingFeeCents: 0 },
  );
  const sessionId = `cs_test_${++sessionCounter}`;
  await db.update(orders).set({ stripeSessionId: sessionId }).where(eq(orders.id, placed.orderId));
  return { customer, product, orderId: placed.orderId, sessionId };
}

const paidEvt = (o: { orderId: string; sessionId: string }, amount: number | null = 10000, currency: string | null = "php") => ({
  ...o,
  amountTotalCents: amount,
  currency,
});

describe("markOrderPaidByStripe (ORD-11, ORD-12)", () => {
  it("marks an unpaid stripe order paid; order status unchanged; history by system", async () => {
    const o = await stripeOrder();
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("paid");
    const row = await getOrder(db, o.orderId);
    expect(row.paymentStatus).toBe("paid");
    expect(row.status).toBe("pending");
    const hist = await historyOf(db, o.orderId);
    expect(hist).toHaveLength(2);
    expect(hist.find((x) => x.changedBy === null)?.note).toMatch(/Stripe/);
  });

  it("currency comparison is case-insensitive", async () => {
    const o = await stripeOrder();
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o, 10000, "PHP"), CFG)).toBe("paid");
  });

  it.each([
    ["amount too low", 9999, "php"],
    ["amount too high", 10001, "php"],
    ["amount missing", null, "php"],
    ["currency mismatch", 10000, "usd"],
    ["currency missing", 10000, null],
  ] as const)("%s -> amount_mismatch, order NOT paid", async (_n, amount, currency) => {
    const o = await stripeOrder();
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o, amount, currency), CFG)).toBe("amount_mismatch");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
    expect(await historyOf(db, o.orderId)).toHaveLength(1);
  });

  it("is idempotent: a duplicate delivery changes nothing and adds no history", async () => {
    const o = await stripeOrder();
    await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG);
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("already_paid");
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("parallel duplicate deliveries produce exactly one payment transition", async () => {
    const o = await stripeOrder();
    const rs = await Promise.all([1, 2, 3].map(() => markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)));
    expect(rs.filter((r) => r === "paid")).toHaveLength(1);
    expect(rs.filter((r) => r === "already_paid")).toHaveLength(2);
  });

  it("an unknown session is ignored", async () => {
    const o = await stripeOrder();
    const r = await markOrderPaidByStripe(asDb(db), paidEvt({ orderId: o.orderId, sessionId: "cs_nope" }), CFG);
    expect(r).toBe("ignored");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a session belonging to a different order is ignored (orderId mismatch)", async () => {
    const a = await stripeOrder();
    const b = await stripeOrder();
    const r = await markOrderPaidByStripe(asDb(db), paidEvt({ orderId: b.orderId, sessionId: a.sessionId }), CFG);
    expect(r).toBe("ignored");
    expect((await getOrder(db, a.orderId)).paymentStatus).toBe("unpaid");
    expect((await getOrder(db, b.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a COD order is never marked paid by Stripe", async () => {
    const o = await stripeOrder({ method: "cod" });
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("ignored");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("a failed payment can later be marked paid", async () => {
    const o = await stripeOrder();
    await markOrderPaymentFailedByStripe(asDb(db), o);
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("paid");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it.each(["refunded", "partially_refunded"] as const)("a %s order is not re-marked paid", async (ps) => {
    const o = await stripeOrder();
    await db.update(orders).set({ paymentStatus: ps }).where(eq(orders.id, o.orderId));
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("already_paid");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe(ps);
  });

  it("payment arriving after cancellation is recorded with a refund note and does not restock or un-cancel", async () => {
    const o = await stripeOrder();
    await db.update(orders).set({ status: "cancelled", stockRestoredAt: new Date() }).where(eq(orders.id, o.orderId));
    await db.update(products).set({ stock: 10 }).where(eq(products.id, o.product.id)); // as restored
    expect(await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG)).toBe("paid");
    const row = await getOrder(db, o.orderId);
    expect(row.status).toBe("cancelled");
    expect(row.paymentStatus).toBe("paid");
    const note = (await historyOf(db, o.orderId)).at(-1)?.note;
    expect(note).toMatch(/refund/i);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });
});

describe("markOrderPaymentFailedByStripe", () => {
  it("unpaid -> failed once", async () => {
    const o = await stripeOrder();
    expect(await markOrderPaymentFailedByStripe(asDb(db), o)).toBe(true);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("failed");
    expect(await markOrderPaymentFailedByStripe(asDb(db), o)).toBe(false);
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("never downgrades a paid order", async () => {
    const o = await stripeOrder();
    await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG);
    expect(await markOrderPaymentFailedByStripe(asDb(db), o)).toBe(false);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("ignores unknown sessions and mismatched order ids", async () => {
    const a = await stripeOrder();
    const b = await stripeOrder();
    expect(await markOrderPaymentFailedByStripe(asDb(db), { orderId: a.orderId, sessionId: "cs_nope" })).toBe(false);
    expect(await markOrderPaymentFailedByStripe(asDb(db), { orderId: b.orderId, sessionId: a.sessionId })).toBe(false);
    expect((await getOrder(db, a.orderId)).paymentStatus).toBe("unpaid");
  });
});

describe("cancelExpiredStripeOrder (D6)", () => {
  it("cancels an unpaid pending order and restores stock exactly once", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    expect(await stockOf(db, o.product.id)).toBe(8);
    const r = await cancelExpiredStripeOrder(asDb(db), o);
    expect(r).toMatchObject({ changed: true, stockRestored: true });
    expect(await stockOf(db, o.product.id)).toBe(10);
    const again = await cancelExpiredStripeOrder(asDb(db), o);
    expect(again).toMatchObject({ changed: false, stockRestored: false });
    expect(await stockOf(db, o.product.id)).toBe(10);
    const row = await getOrder(db, o.orderId);
    expect(row.status).toBe("cancelled");
    expect(row.paymentStatus).toBe("unpaid");
    const c = (await historyOf(db, o.orderId)).find((x) => x.status === "cancelled");
    expect(c?.changedBy).toBeNull();
    expect(c?.note).toMatch(/expired/i);
  });

  it("parallel expiry deliveries restore once", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    const rs = await Promise.all([1, 2, 3].map(() => cancelExpiredStripeOrder(asDb(db), o)));
    expect(rs.filter((r) => r?.stockRestored)).toHaveLength(1);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("skips (null) and leaves a paid order untouched", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    await markOrderPaidByStripe(asDb(db), paidEvt(o), CFG);
    expect(await cancelExpiredStripeOrder(asDb(db), o)).toBeNull();
    expect((await getOrder(db, o.orderId)).status).toBe("pending");
    expect(await stockOf(db, o.product.id)).toBe(8);
  });

  it("skips an order that has moved past pending", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, o.orderId));
    expect(await cancelExpiredStripeOrder(asDb(db), o)).toBeNull();
    expect(await stockOf(db, o.product.id)).toBe(8);
  });

  it("skips unknown sessions and mismatched order ids", async () => {
    const a = await stripeOrder({ orderStock: 10 });
    const b = await stripeOrder({ orderStock: 10 });
    expect(await cancelExpiredStripeOrder(asDb(db), { orderId: a.orderId, sessionId: "cs_nope" })).toBeNull();
    expect(await cancelExpiredStripeOrder(asDb(db), { orderId: b.orderId, sessionId: a.sessionId })).toBeNull();
    expect((await getOrder(db, a.orderId)).status).toBe("pending");
    expect((await getOrder(db, b.orderId)).status).toBe("pending");
  });

  it("a COD order is never cancelled by an expiry event", async () => {
    const o = await stripeOrder({ method: "cod" });
    expect(await cancelExpiredStripeOrder(asDb(db), o)).toBeNull();
    expect((await getOrder(db, o.orderId)).status).toBe("pending");
  });
});

// ---------------------------------------------------------------- processor

function session(o: { orderId: string; sessionId: string }, over: Record<string, unknown> = {}) {
  return {
    id: o.sessionId,
    payment_status: "paid",
    amount_total: 10000,
    currency: "php",
    metadata: { orderId: o.orderId },
    client_reference_id: o.orderId,
    ...over,
  };
}
const evt = (type: string, object: unknown) => ({ id: "evt_1", type, data: { object } }) as unknown as Stripe.Event;

describe("processStripeEvent", () => {
  it("checkout.session.completed with payment_status paid marks the order paid", async () => {
    const o = await stripeOrder();
    const out = await processStripeEvent(asDb(db), evt("checkout.session.completed", session(o)), CFG);
    expect(out).toMatchObject({ orderId: o.orderId, note: "paid" });
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("completed but not yet paid (delayed method) does nothing; async_payment_succeeded then pays", async () => {
    const o = await stripeOrder();
    const out = await processStripeEvent(
      asDb(db),
      evt("checkout.session.completed", session(o, { payment_status: "unpaid" })),
      CFG,
    );
    expect(out.note).toBe("session not paid yet");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
    await processStripeEvent(asDb(db), evt("checkout.session.async_payment_succeeded", session(o)), CFG);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("duplicate delivery is idempotent", async () => {
    const o = await stripeOrder();
    await processStripeEvent(asDb(db), evt("checkout.session.completed", session(o)), CFG);
    const out = await processStripeEvent(asDb(db), evt("checkout.session.completed", session(o)), CFG);
    expect(out.note).toBe("already_paid");
    expect(await historyOf(db, o.orderId)).toHaveLength(2);
  });

  it("tampered amount is not marked paid and is logged", async () => {
    const o = await stripeOrder();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await processStripeEvent(
      asDb(db),
      evt("checkout.session.completed", session(o, { amount_total: 100 })),
      CFG,
    );
    expect(out.note).toBe("amount_mismatch");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("no order reference, or metadata/client_reference_id disagreeing, is a no-op", async () => {
    const o = await stripeOrder();
    const other = await stripeOrder();
    const none = await processStripeEvent(
      asDb(db),
      evt("checkout.session.completed", session(o, { metadata: {}, client_reference_id: null })),
      CFG,
    );
    expect(none.note).toBe("no order reference");
    const disagree = await processStripeEvent(
      asDb(db),
      evt("checkout.session.completed", session(o, { client_reference_id: other.orderId })),
      CFG,
    );
    expect(disagree.note).toBe("no order reference");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
    expect((await getOrder(db, other.orderId)).paymentStatus).toBe("unpaid");
  });

  it("falls back to client_reference_id when metadata is missing", async () => {
    const o = await stripeOrder();
    const out = await processStripeEvent(
      asDb(db),
      evt("checkout.session.completed", session(o, { metadata: null })),
      CFG,
    );
    expect(out.note).toBe("paid");
  });

  it("async_payment_failed marks failed", async () => {
    const o = await stripeOrder();
    const out = await processStripeEvent(asDb(db), evt("checkout.session.async_payment_failed", session(o)), CFG);
    expect(out.note).toBe("failed");
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("failed");
  });

  it("expired cancels, restocks once, and reports the slugs to revalidate", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    const out = await processStripeEvent(asDb(db), evt("checkout.session.expired", session(o)), CFG);
    expect(out.note).toBe("cancelled");
    expect(out.stockSlugs).toEqual([o.product.slug]);
    expect(await stockOf(db, o.product.id)).toBe(10);
    const again = await processStripeEvent(asDb(db), evt("checkout.session.expired", session(o)), CFG);
    expect(again.note).toBe("already cancelled");
    expect(again.stockSlugs).toEqual([]);
    expect(await stockOf(db, o.product.id)).toBe(10);
  });

  it("expired for a paid order is skipped", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    await processStripeEvent(asDb(db), evt("checkout.session.completed", session(o)), CFG);
    const out = await processStripeEvent(asDb(db), evt("checkout.session.expired", session(o)), CFG);
    expect(out.note).toBe("skipped");
    expect((await getOrder(db, o.orderId)).status).toBe("pending");
  });

  it("unrelated event types are ignored", async () => {
    const out = await processStripeEvent(asDb(db), evt("charge.refunded", {}), CFG);
    expect(out.note).toBe("ignored charge.refunded");
  });
});

// -------------------------------------------------------------- route handler

const SECRET = "whsec_test_secret";
const signer = new StripeSdk("sk_test_dummy");

function webhookRequest(payload: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/stripe/webhook", { method: "POST", body: payload, headers });
}
const signed = (payload: string, secret = SECRET) =>
  signer.webhooks.generateTestHeaderString({ payload, secret });

describe("stripe webhook route signature verification (ORD-12)", () => {
  it("rejects a request with no signature header (400) and changes nothing", async () => {
    const o = await stripeOrder();
    const body = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: session(o) } });
    const res = await POST(webhookRequest(body));
    expect(res.status).toBe(400);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("rejects an invalid signature (400) and does NOT mark the order paid", async () => {
    const o = await stripeOrder();
    const body = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: session(o) } });
    const res = await POST(webhookRequest(body, { "stripe-signature": "t=1,v1=deadbeef" }));
    expect(res.status).toBe(400);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("rejects a signature made with the wrong secret", async () => {
    const o = await stripeOrder();
    const body = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: session(o) } });
    const res = await POST(webhookRequest(body, { "stripe-signature": signed(body, "whsec_attacker") }));
    expect(res.status).toBe(400);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("rejects a body modified after signing (tampered amount)", async () => {
    const o = await stripeOrder();
    const good = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: session(o) } });
    const header = signed(good);
    const tampered = good.replace("10000", "1");
    const res = await POST(webhookRequest(tampered, { "stripe-signature": header }));
    expect(res.status).toBe(400);
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("unpaid");
  });

  it("accepts a correctly signed event and marks the order paid", async () => {
    const o = await stripeOrder();
    const body = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: session(o) } });
    const res = await POST(webhookRequest(body, { "stripe-signature": signed(body) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, note: "paid" });
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });

  it("a signed expired event restocks and revalidates the product cache tags", async () => {
    const o = await stripeOrder({ orderStock: 10 });
    const body = JSON.stringify({ id: "evt_2", object: "event", type: "checkout.session.expired", data: { object: session(o) } });
    const res = await POST(webhookRequest(body, { "stripe-signature": signed(body) }));
    expect(res.status).toBe(200);
    expect(await stockOf(db, o.product.id)).toBe(10);
    expect(h.revalidateTag).toHaveBeenCalledWith(`product:${o.product.slug}`, { expire: 0 });
  });

  it("returns 404 when Stripe is not configured and 501 when the webhook secret is missing", async () => {
    h.env.STRIPE_SECRET_KEY = undefined;
    expect((await POST(webhookRequest("{}", { "stripe-signature": "x" }))).status).toBe(404);
    h.env.STRIPE_SECRET_KEY = "sk_test_dummy";
    h.env.STRIPE_WEBHOOK_SECRET = undefined;
    expect((await POST(webhookRequest("{}", { "stripe-signature": "x" }))).status).toBe(501);
  });
});
