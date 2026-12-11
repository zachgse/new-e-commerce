// Order actions/queries added after the first release: guest lookup rate limiting,
// cart quote, Maya payment actions (decisions.md "Order lifecycle notes", ORD-13, AUTH-04, D4, D11).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders, products } from "@/lib/db/schema";
import { setMayaCheckout } from "@/features/orders/repositories/order-repository";
import { createOrder, cancelOrder } from "@/features/orders/services/order-service";
import { verifyCheckoutMetadata } from "@/features/orders/services/maya-checkout";
import { getPayableMayaOrder, quoteCart } from "@/features/orders/services/order-queries";
import { resetRateLimits } from "@/lib/rate-limit";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, counts, makeLegacyCod, orderInput, rejection } from "../helpers/orders";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  ip: "1.1.1.1",
  userId: null as string | null,
  role: "customer" as "customer" | "admin",
  provider: null as null | {
    name: "maya";
    createCheckoutSession: ReturnType<typeof vi.fn>;
    getPaymentState: ReturnType<typeof vi.fn>;
    getPaymentReference: ReturnType<typeof vi.fn>;
    getCheckout: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": h.ip }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ SHIPPING_FLAT_FEE: "0", BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234" }) }));
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => h.provider, PAYMENT_CURRENCY: "PHP" }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!h.userId) {
      const { UnauthorizedError } = await import("@/lib/errors");
      throw new UnauthorizedError();
    }
    return { id: h.userId, role: h.role, status: "active", isAnonymous: false };
  },
  requireAdmin: async () => {
    throw new Error("not used");
  },
}));

import {
  lookupOrderAction,
  placeOrderAction,
  quoteCartAction,
  resumeMayaPaymentAction,
  syncMayaPaymentAction,
} from "@/features/orders/actions";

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
  resetRateLimits();
  h.ip = "1.1.1.1";
  h.userId = null;
  h.provider = null;
  h.role = "customer";
});

/** What the checkout form posts (D19): a PSGC barangay code (Tondo I/II, Barangay 1) + specific address. */
const BARANGAY_CODE = "1380601001";
function placeInput(items: { productId: string; quantity: number }[], over: Record<string, unknown> = {}) {
  return orderInput(items, {
    shipping: { name: "Juan Dela Cruz", phone: "0917 123 4567", barangayCode: BARANGAY_CODE, address: "123 Rizal Street" },
    ...over,
  });
}

async function place({ paymentMethod, ...over }: Record<string, unknown> = {}) {
  const user = await insertUser(db);
  const p = await insertProduct(db, { amount: "25.00", stock: 10 });
  const r = await createOrder(
    asDb(db),
    user,
    orderInput([{ productId: p.id, quantity: 1 }], over),
    { shippingFeeCents: 0 },
  );
  if (paymentMethod === "cod") await makeLegacyCod(db, r.orderId);
  const [row] = await db.select().from(orders).where(eq(orders.id, r.orderId));
  return { user, product: p, order: row };
}

const UNKNOWN = "33333333-3333-4333-8333-333333333333";

describe("lookupOrderAction rate limiting", () => {
  it("returns the order when number + email match", async () => {
    const { order } = await place({ contactEmail: "Ann@Example.com" });
    const res = await lookupOrderAction({ orderNumber: order.orderNumber, email: "ann@example.com" });
    expect(res.ok && res.data.id).toBe(order.id);
  });

  it("wrong email and unknown number give the same generic not-found", async () => {
    const { order } = await place({ contactEmail: "ann@example.com" });
    const a = await lookupOrderAction({ orderNumber: order.orderNumber, email: "eve@example.com" });
    const b = await lookupOrderAction({ orderNumber: "NOPE-0000", email: "ann@example.com" });
    expect(a).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(b).toEqual(a);
  });

  it("invalid input is a validation error, not a crash", async () => {
    expect(await lookupOrderAction({ orderNumber: "", email: "x" })).toMatchObject({
      ok: false,
      code: "VALIDATION",
    });
  });

  it("RATE_LIMITED after 5 attempts on one order number (even from different IPs)", async () => {
    for (let i = 0; i < 5; i++) {
      h.ip = `10.0.0.${i}`;
      const r = await lookupOrderAction({ orderNumber: "PB-1", email: "a@example.com" });
      expect(r).toMatchObject({ ok: false, code: "NOT_FOUND" });
    }
    h.ip = "10.0.0.99";
    expect(await lookupOrderAction({ orderNumber: "PB-1", email: "a@example.com" })).toMatchObject({
      ok: false,
      code: "RATE_LIMITED",
    });
    // A different order number is unaffected.
    expect(await lookupOrderAction({ orderNumber: "PB-2", email: "a@example.com" })).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("the per-order limit also blocks the correct email once exceeded", async () => {
    const { order } = await place({ contactEmail: "ann@example.com" });
    for (let i = 0; i < 5; i++) {
      await lookupOrderAction({ orderNumber: order.orderNumber, email: "wrong@example.com" });
    }
    expect(
      await lookupOrderAction({ orderNumber: order.orderNumber, email: "ann@example.com" }),
    ).toMatchObject({ ok: false, code: "RATE_LIMITED" });
  });

  it("RATE_LIMITED after 10 attempts from one IP across different order numbers", async () => {
    for (let i = 0; i < 10; i++) {
      const r = await lookupOrderAction({ orderNumber: `PB-${i + 100}`, email: "a@example.com" });
      expect(r).toMatchObject({ code: "NOT_FOUND" });
    }
    expect(await lookupOrderAction({ orderNumber: "PB-999", email: "a@example.com" })).toMatchObject({
      ok: false,
      code: "RATE_LIMITED",
    });
    h.ip = "2.2.2.2";
    expect(await lookupOrderAction({ orderNumber: "PB-999", email: "a@example.com" })).toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("quoteCart / quoteCartAction (ORD-13: display only)", () => {
  it("returns current price cents and stock for active products only", async () => {
    const a = await insertProduct(db, { amount: "19.99", stock: 3, name: "A", image: "/a.png" });
    const inactive = await insertProduct(db, { status: "inactive" });
    const archived = await insertProduct(db, { status: "archived" });
    const q = await quoteCart(asDb(db), {
      items: [a, inactive, archived, { id: UNKNOWN }].map((p) => ({ productId: p.id, quantity: 1 })),
    });
    expect(q.lines).toEqual([
      { productId: a.id, name: "A", image: "/a.png", slug: a.slug, unitPriceCents: 1999, stock: 3 },
    ]);
  });

  it("reflects a price/stock change, ignoring any client-sent price", async () => {
    const a = await insertProduct(db, { amount: "10.00", stock: 5 });
    await db.execute(sql`update products set amount = '12.50', stock = 1 where id = ${a.id}`);
    const res = await quoteCartAction({ items: [{ productId: a.id, quantity: 4, unitPriceCents: 1 }] });
    expect(res).toMatchObject({ ok: true, data: { lines: [{ unitPriceCents: 1250, stock: 1 }] } });
  });

  it("de-duplicates repeated product ids", async () => {
    const a = await insertProduct(db);
    const res = await quoteCartAction({
      items: [
        { productId: a.id, quantity: 1 },
        { productId: a.id, quantity: 2 },
      ],
    });
    expect(res.ok && res.data.lines).toHaveLength(1);
  });

  it.each([
    ["empty items", { items: [] }],
    ["not an array", { items: "x" }],
    ["bad uuid", { items: [{ productId: "nope", quantity: 1 }] }],
    ["zero quantity", { items: [{ productId: UNKNOWN, quantity: 0 }] }],
    ["negative quantity", { items: [{ productId: UNKNOWN, quantity: -1 }] }],
    ["fractional quantity", { items: [{ productId: UNKNOWN, quantity: 1.5 }] }],
    ["quantity > 99", { items: [{ productId: UNKNOWN, quantity: 100 }] }],
    ["null", null],
  ])("rejects %s", async (_n, input) => {
    expect(await quoteCartAction(input)).toMatchObject({ ok: false, code: "VALIDATION" });
  });

  it("rejects more than 50 lines", async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({
      productId: `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`,
      quantity: 1,
    }));
    expect(await quoteCartAction({ items })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});

describe("setMayaCheckout is conditional (first writer wins)", () => {
  it("first call returns true; second returns false and leaves the stored values unchanged", async () => {
    const { order } = await place({ paymentMethod: "maya" });
    expect(await setMayaCheckout(asDb(db), order.id, "co_a", "https://pay.example/a")).toBe(true);
    expect(await setMayaCheckout(asDb(db), order.id, "co_b", "https://pay.example/b")).toBe(false);
    const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(row).toMatchObject({ mayaCheckoutId: "co_a", mayaCheckoutUrl: "https://pay.example/a" });
  });

  it("an unknown order returns false", async () => {
    expect(await setMayaCheckout(asDb(db), UNKNOWN, "co_x", "https://pay.example/x")).toBe(false);
  });
});

describe("getPayableMayaOrder", () => {
  async function mayaOrder() {
    const s = await place({ paymentMethod: "maya" });
    await db
      .update(orders)
      .set({ mayaCheckoutId: "co_1", mayaCheckoutUrl: "https://pay.example/co_1" })
      .where(eq(orders.id, s.order.id));
    return s;
  }

  it("owner of a pending unpaid Maya order with a checkout gets the order id and stored url", async () => {
    const { user, order } = await mayaOrder();
    expect(await getPayableMayaOrder(asDb(db), user.id, order.id)).toEqual({
      orderId: order.id,
      url: "https://pay.example/co_1",
    });
  });

  it("someone else's order, unknown id, and malformed id are NotFound", async () => {
    const { order } = await mayaOrder();
    const other = await insertUser(db);
    expect(await rejection(getPayableMayaOrder(asDb(db), other.id, order.id))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getPayableMayaOrder(asDb(db), other.id, UNKNOWN))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getPayableMayaOrder(asDb(db), other.id, "x"))).toBeInstanceOf(NotFoundError);
  });

  it.each([
    ["paid", { paymentStatus: "paid" as const }],
    // A failed Maya checkout cannot be retried (the order is cancelled), so "failed" is no longer payable.
    ["failed", { paymentStatus: "failed" as const }],
    ["refunded", { paymentStatus: "refunded" as const }],
    ["processing", { status: "processing" as const }],
    ["cancelled", { status: "cancelled" as const }],
    ["no checkout id", { mayaCheckoutId: null }],
    ["no checkout url", { mayaCheckoutUrl: null }],
    ["cod", { paymentMethod: "cod" as const }],
  ])("non-payable state (%s) is Conflict", async (_n, patch) => {
    const { user, order } = await mayaOrder();
    await db.update(orders).set(patch).where(eq(orders.id, order.id));
    expect(await rejection(getPayableMayaOrder(asDb(db), user.id, order.id))).toBeInstanceOf(ConflictError);
  });

  it("an order cancelled through the service is Conflict", async () => {
    const { user, order } = await mayaOrder();
    await cancelOrder(asDb(db), { id: user.id, role: "customer", status: "active" }, order.id, {});
    expect(await rejection(getPayableMayaOrder(asDb(db), user.id, order.id))).toBeInstanceOf(ConflictError);
  });
});

function provider(state: unknown) {
  return {
    name: "maya" as const,
    createCheckoutSession: vi.fn(),
    getPaymentState: vi.fn(async () => state),
    getPaymentReference: vi.fn(),
    getCheckout: vi.fn(async (): Promise<unknown> => null),
  };
}

describe("resumeMayaPaymentAction", () => {
  async function mayaOrder() {
    const s = await place({ paymentMethod: "maya" });
    await db
      .update(orders)
      .set({ mayaCheckoutId: "co_9", mayaCheckoutUrl: "https://pay.example/co_9" })
      .where(eq(orders.id, s.order.id));
    return s;
  }
  const rowOf = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];

  it("requires a session", async () => {
    expect(await resumeMayaPaymentAction({ orderId: UNKNOWN })).toMatchObject({
      ok: false,
      code: "UNAUTHORIZED",
    });
  });

  it("open payment -> stored url, reconciled first, and the order is NOT marked paid", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    expect(res).toEqual({ ok: true, data: { url: "https://pay.example/co_9" } });
    expect(h.provider.getPaymentState).toHaveBeenCalledTimes(1);
    expect((await rowOf(order.id)).paymentStatus).toBe("unpaid");
  });

  it("paid at Maya -> conflict 'being confirmed', and the order is now paid (state came from Maya)", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "paid", amountCents: 2500, currency: "PHP" });
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(!res.ok && res.error).toMatch(/being confirmed/i);
    expect((await rowOf(order.id)).paymentStatus).toBe("paid");
  });

  it("paid at Maya with a wrong amount -> conflict, order NOT paid", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "paid", amountCents: 1, currency: "PHP" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    spy.mockRestore();
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((await rowOf(order.id)).paymentStatus).toBe("unpaid");
  });

  it("expired at Maya -> conflict 'expired', order cancelled and restocked", async () => {
    const { user, order, product } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "expired" });
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(!res.ok && res.error).toMatch(/expired/i);
    expect((await rowOf(order.id)).status).toBe("cancelled");
    expect((await db.select().from(products).where(eq(products.id, product.id)))[0].stock).toBe(10);
  });

  it("failed at Maya -> conflict 'did not go through', order cancelled", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "failed" });
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(!res.ok && res.error).toMatch(/did not go through/i);
    expect(await rowOf(order.id)).toMatchObject({ status: "cancelled", paymentStatus: "failed" });
  });

  it("another customer cannot resume (NOT_FOUND) and Maya is never asked", async () => {
    const { order } = await mayaOrder();
    const other = await insertUser(db);
    h.userId = other.id;
    h.provider = provider({ status: "open" });
    expect(await resumeMayaPaymentAction({ orderId: order.id })).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(h.provider.getPaymentState).not.toHaveBeenCalled();
  });

  it("an order that is no longer payable is CONFLICT and Maya is not asked", async () => {
    const { user, order } = await mayaOrder();
    await db.update(orders).set({ paymentStatus: "paid" }).where(eq(orders.id, order.id));
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    expect(await resumeMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(h.provider.getPaymentState).not.toHaveBeenCalled();
  });

  it("is rate limited per user and order: 10 per minute, the 11th is RATE_LIMITED", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    for (let i = 0; i < 10; i++) {
      expect(await resumeMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: true });
    }
    expect(await resumeMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(h.provider.getPaymentState).toHaveBeenCalledTimes(10);
  });

  it("no provider configured -> validation error", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = null;
    expect(await resumeMayaPaymentAction({ orderId: order.id })).toMatchObject({
      ok: false,
      code: "VALIDATION",
    });
  });

  it("invalid order id -> validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider({ status: "open" });
    expect(await resumeMayaPaymentAction({ orderId: "nope" })).toMatchObject({
      ok: false,
      code: "VALIDATION",
    });
  });

  it("a Maya outage surfaces as a generic error with no detail", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    h.provider.getPaymentState.mockRejectedValue(new Error("secret-key sk-live-123 rejected"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await resumeMayaPaymentAction({ orderId: order.id });
    spy.mockRestore();
    expect(res).toMatchObject({ ok: false, code: "INTERNAL" });
    expect(JSON.stringify(res)).not.toContain("sk-live");
  });
});

describe("syncMayaPaymentAction (return-path reconciliation)", () => {
  async function mayaOrder() {
    const s = await place({ paymentMethod: "maya" });
    await db
      .update(orders)
      .set({ mayaCheckoutId: "co_s", mayaCheckoutUrl: "https://pay.example/co_s" })
      .where(eq(orders.id, s.order.id));
    return s;
  }

  it("requires a session", async () => {
    expect(await syncMayaPaymentAction({ orderId: UNKNOWN })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });

  it("owner: paid at Maya -> order marked paid and the result reports it", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "paid", amountCents: 2500, currency: "PHP" });
    const res = await syncMayaPaymentAction({ orderId: order.id });
    expect(res).toEqual({
      ok: true,
      data: {
        orderId: order.id,
        outcome: "paid",
        changed: true,
        exists: true,
        paymentStatus: "paid",
        orderStatus: "processing",
      },
    });
  });

  it("owner: open -> unchanged", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({
      ok: true,
      data: { outcome: "open", changed: false, paymentStatus: "unpaid", orderStatus: "pending" },
    });
  });

  it("owner: expired -> cancelled and restocked", async () => {
    const { user, order, product } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "expired" });
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({
      ok: true,
      data: { outcome: "expired", changed: true, orderStatus: "cancelled" },
    });
    expect((await db.select().from(products).where(eq(products.id, product.id)))[0].stock).toBe(10);
  });

  it("an admin may sync any order", async () => {
    const { order } = await mayaOrder();
    h.userId = (await insertUser(db, { role: "admin" })).id;
    h.role = "admin";
    h.provider = provider({ status: "paid", amountCents: 2500, currency: "PHP" });
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: true, data: { outcome: "paid" } });
  });

  it("another customer gets NOT_FOUND (AUTH-04) and Maya is never asked", async () => {
    const { order } = await mayaOrder();
    h.userId = (await insertUser(db)).id;
    h.provider = provider({ status: "paid", amountCents: 2500, currency: "PHP" });
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(h.provider.getPaymentState).not.toHaveBeenCalled();
    expect((await db.select().from(orders).where(eq(orders.id, order.id)))[0].paymentStatus).toBe("unpaid");
  });

  it("an unknown reference not yet paid reports exists:false with null statuses; an invalid id is a validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider({ status: "open" });
    expect(await syncMayaPaymentAction({ orderId: UNKNOWN })).toEqual({
      ok: true,
      data: { orderId: UNKNOWN, outcome: "open", changed: false, exists: false, paymentStatus: null, orderStatus: null },
    });
    expect(await syncMayaPaymentAction({ orderId: "nope" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("a paid but forged checkout creates nothing and reveals no order", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider({ status: "paid", amountCents: 2500, currency: "PHP", paymentId: "co_f" });
    prov.getCheckout.mockResolvedValue({ checkoutId: "co_f", referenceNumber: UNKNOWN, metadata: { v: 1, p: {}, sig: "0".repeat(64) }, createdAt: null });
    h.provider = prov;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await syncMayaPaymentAction({ orderId: UNKNOWN });
    spy.mockRestore();
    expect(res).toMatchObject({ ok: true, data: { outcome: "invalid", exists: false, paymentStatus: null, orderStatus: null } });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("a COD order is ignored (nothing changes, Maya not asked)", async () => {
    const { user, order } = await place({ paymentMethod: "cod" });
    h.userId = user.id;
    h.provider = provider({ status: "paid", amountCents: 2500, currency: "PHP" });
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({
      ok: true,
      data: { outcome: "ignored", changed: false, paymentStatus: "unpaid" },
    });
    expect(h.provider.getPaymentState).not.toHaveBeenCalled();
  });

  it("is rate limited per IP (61st call in a minute, across users and references) before any provider call", async () => {
    h.provider = provider({ status: "open" });
    for (let i = 0; i < 60; i++) {
      h.userId = (await insertUser(db)).id;
      expect(await syncMayaPaymentAction({ orderId: crypto.randomUUID() })).toMatchObject({ ok: true });
    }
    const calls = h.provider.getPaymentState.mock.calls.length;
    expect(calls).toBe(60);
    h.userId = (await insertUser(db)).id;
    expect(await syncMayaPaymentAction({ orderId: crypto.randomUUID() })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(h.provider.getPaymentState).toHaveBeenCalledTimes(60);
    // A different IP is unaffected.
    h.ip = "9.9.9.9";
    expect(await syncMayaPaymentAction({ orderId: crypto.randomUUID() })).toMatchObject({ ok: true });
  });

  it("is rate limited per user and order (21st call in a minute)", async () => {
    const { user, order } = await mayaOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open" });
    for (let i = 0; i < 20; i++) {
      expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: true });
    }
    expect(await syncMayaPaymentAction({ orderId: order.id })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
  });
});

describe("placeOrderAction with Maya: checkout-first, no writes (ORD-11, ORD-13, INV-02)", () => {
  async function input(qty = 2) {
    const p = await insertProduct(db, { amount: "25.00", stock: 10 });
    return { p, body: placeInput([{ productId: p.id, quantity: qty }], { paymentMethod: "maya" }) };
  }
  const stockOfProduct = async (id: string) => (await db.select().from(products).where(eq(products.id, id)))[0].stock;
  const rowCounts = () => counts(db);
  function okProvider() {
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_new", url: "https://pay.example/co_new" });
    return prov;
  }

  it("returns only { redirectUrl } and writes NO order, items or history; stock is untouched", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = okProvider();
    const { p, body } = await input();
    const before = await rowCounts();
    const res = await placeOrderAction(body);
    expect(res).toEqual({ ok: true, data: { redirectUrl: "https://pay.example/co_new" } });
    expect(await rowCounts()).toEqual(before);
    expect(before).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("signed metadata carries SERVER prices, ignoring tampered client price fields", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = okProvider();
    h.provider = prov;
    const { p, body } = await input();
    const tampered = { ...body, items: body.items.map((i) => ({ ...i, unitPriceCents: 1, price: 0.01 })) };
    await placeOrderAction(tampered);
    const arg = prov.createCheckoutSession.mock.calls[0][0];
    expect(arg.items[0].unitPriceCents).toBe(2500);
    expect(arg.shippingFeeCents).toBe(0);
    const payload = verifyCheckoutMetadata(arg.metadata);
    expect(payload).not.toBeNull();
    expect(payload).toMatchObject({
      ref: arg.id,
      uid: h.userId,
      items: [{ id: p.id, qty: 2, cents: 2500 }],
      fee: 0,
      total: 5000,
      pm: "maya",
    });
    expect(arg.redirectPaths.success).toBe(`/checkout/success?order=${arg.id}`);
  });

  it("an unavailable product gives the same field error as createOrder and writes nothing", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = okProvider();
    h.provider = prov;
    const { p, body } = await input();
    await db.update(products).set({ status: "archived" }).where(eq(products.id, p.id));
    const res = await placeOrderAction(body);
    expect(res).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { [`items.${p.id}`]: "unavailable" } });
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
    expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
  });

  it("insufficient stock gives the same 'stock:N' field error as createOrder and writes nothing", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = okProvider();
    h.provider = prov;
    const { p, body } = await input(11);
    const res = await placeOrderAction(body);
    expect(res).toMatchObject({ ok: false, code: "VALIDATION", fieldErrors: { [`items.${p.id}`]: "stock:10" } });
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
    expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("if the provider throws: safe CONFLICT, nothing written, stock unchanged", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockRejectedValue(new Error("Maya POST -> 401: bad key pk-live-xyz"));
    h.provider = prov;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { p, body } = await input();
    const res = await placeOrderAction(body);
    spy.mockRestore();
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(JSON.stringify(res)).not.toContain("pk-live");
    expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("repeating the click before payment creates a fresh checkout each time but still writes nothing", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = okProvider();
    h.provider = prov;
    const { p, body } = await input();
    await placeOrderAction(body);
    await placeOrderAction(body);
    expect(prov.createCheckoutSession).toHaveBeenCalledTimes(2);
    const [a, b] = prov.createCheckoutSession.mock.calls.map((c) => c[0].id);
    expect(a).not.toBe(b);
    expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("when this attempt already became an order, points at that order and creates no new checkout", async () => {
    const user = await insertUser(db);
    h.userId = user.id;
    const prov = okProvider();
    h.provider = prov;
    const { body } = await input();
    const existing = await createOrder(
      asDb(db),
      user,
      orderInput(body.items, { idempotencyKey: body.idempotencyKey }),
      { shippingFeeCents: 0 },
    );
    const res = await placeOrderAction(body);
    expect(res).toEqual({ ok: true, data: { redirectUrl: `/checkout/success?order=${existing.orderId}` } });
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("without a configured provider a Maya order is rejected before anything is created", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = null;
    const { p, body } = await input();
    expect(await placeOrderAction(body)).toMatchObject({
      ok: false,
      code: "VALIDATION",
      error: "Online payment is not available right now.",
    });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("rejects paymentMethod cod with a validation error, writes nothing and never calls the provider", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    h.provider = prov;
    const p = await insertProduct(db, { amount: "25.00", stock: 10 });
    const res = await placeOrderAction(placeInput([{ productId: p.id, quantity: 1 }], { paymentMethod: "cod" }));
    expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("the retired 'stripe' payment method is a validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider(null);
    const { body } = await input();
    expect(await placeOrderAction({ ...body, paymentMethod: "stripe" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  describe("PSGC shipping address (D19, ORD-08, ORD-13)", () => {
    const withShipping = (body: { items: unknown[] }, shipping: Record<string, unknown>) =>
      ({ ...body, shipping: { name: "Juan Dela Cruz", phone: "0917 123 4567", ...shipping } }) as never;

    it("signs the SERVER-composed address from the barangay code + specific address", async () => {
      h.userId = (await insertUser(db)).id;
      const prov = okProvider();
      h.provider = prov;
      const { body } = await input();
      await placeOrderAction(body);
      const payload = verifyCheckoutMetadata(prov.createCheckoutSession.mock.calls[0][0].metadata);
      expect(payload?.ship).toEqual({
        name: "Juan Dela Cruz",
        phone: "0917 123 4567",
        address: "123 Rizal Street\nBarangay 1, Tondo I/II, City of Manila, National Capital Region (NCR)",
      });
    });

    it("ignores client-sent place names and a forged place object", async () => {
      h.userId = (await insertUser(db)).id;
      const prov = okProvider();
      h.provider = prov;
      const { body } = await input();
      const forged = {
        ...body,
        place: { region: "Hacked", province: "Hacked", city: "Hacked", barangay: "Hacked" },
        shipping: {
          ...body.shipping,
          region: "Hacked",
          province: "Hacked",
          city: "Hacked",
          barangay: "Hacked",
          place: { region: "Hacked", city: "Hacked" },
        },
      };
      expect(await placeOrderAction(forged as never)).toMatchObject({ ok: true });
      const payload = verifyCheckoutMetadata(prov.createCheckoutSession.mock.calls[0][0].metadata);
      expect(payload?.ship.address).not.toContain("Hacked");
      expect(payload?.ship.address).toContain("Tondo I/II");
    });

    it.each([
      ["a well-formed but unknown code", "9999999999"],
      ["a barangay suffix that does not exist in a real city", "1380601999"],
      ["too short", "138060100"],
      ["too long", "13806010011"],
      ["non-numeric", "13806010ab"],
      ["empty", ""],
      ["padded text (not a code)", "Barangay 1, Tondo"],
    ])("rejects %s with fieldErrors[shipping.barangayCode], no checkout and no rows", async (_label, code) => {
      h.userId = (await insertUser(db)).id;
      const prov = okProvider();
      h.provider = prov;
      const { p, body } = await input();
      const res = await placeOrderAction(withShipping(body, { barangayCode: code, address: "123 Rizal Street" }));
      expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
      expect((res as { fieldErrors?: Record<string, string> }).fieldErrors).toHaveProperty("shipping.barangayCode");
      expect(prov.createCheckoutSession).not.toHaveBeenCalled();
      expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
      expect(await stockOfProduct(p.id)).toBe(10);
    });

    it("rejects a missing or non-string barangay code", async () => {
      h.userId = (await insertUser(db)).id;
      const prov = okProvider();
      h.provider = prov;
      const { body } = await input();
      for (const shipping of [{ address: "123 Rizal Street" }, { barangayCode: 1380601001, address: "123 Rizal Street" }]) {
        const res = await placeOrderAction(withShipping(body, shipping));
        expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
        expect((res as { fieldErrors?: Record<string, string> }).fieldErrors).toHaveProperty("shipping.barangayCode");
      }
      expect(prov.createCheckoutSession).not.toHaveBeenCalled();
      expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
    });

    it.each([
      ["too short", "ab"],
      ["blank", "   "],
      ["over 300 characters", "x".repeat(301)],
    ])("rejects a specific address that is %s with fieldErrors[shipping.address]", async (_label, address) => {
      h.userId = (await insertUser(db)).id;
      const prov = okProvider();
      h.provider = prov;
      const { body } = await input();
      const res = await placeOrderAction(withShipping(body, { barangayCode: BARANGAY_CODE, address }));
      expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
      expect((res as { fieldErrors?: Record<string, string> }).fieldErrors).toHaveProperty("shipping.address");
      expect(prov.createCheckoutSession).not.toHaveBeenCalled();
      expect(await rowCounts()).toEqual({ orders: 0, items: 0, history: 0 });
    });

    it("accepts a specific address of exactly 300 characters and 3 characters", async () => {
      h.userId = (await insertUser(db)).id;
      h.provider = okProvider();
      const { body } = await input();
      for (const address of ["x".repeat(300), "1 A"]) {
        expect(await placeOrderAction(withShipping(body, { barangayCode: BARANGAY_CODE, address }))).toMatchObject({ ok: true });
      }
    });
  });

  it("requires a session", async () => {
    const { body } = await input();
    expect(await placeOrderAction(body)).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });
});
