// Order actions/queries added after the first release: guest lookup rate limiting,
// cart quote, Maya payment actions (decisions.md "Order lifecycle notes", ORD-13, AUTH-04, D4, D11).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders, products } from "@/lib/db/schema";
import { setMayaCheckout } from "@/features/orders/repositories/order-repository";
import { createOrder, cancelOrder } from "@/features/orders/services/order-service";
import { getPayableMayaOrder, quoteCart } from "@/features/orders/services/order-queries";
import { resetRateLimits } from "@/lib/rate-limit";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, orderInput, rejection } from "../helpers/orders";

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
vi.mock("@/lib/env", () => ({ getEnv: () => ({ SHIPPING_FLAT_FEE: "0" }) }));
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

async function place(over: Record<string, unknown> = {}) {
  const user = await insertUser(db);
  const p = await insertProduct(db, { amount: "25.00", stock: 10 });
  const r = await createOrder(
    asDb(db),
    user,
    orderInput([{ productId: p.id, quantity: 1 }], over),
    { shippingFeeCents: 0 },
  );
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
      data: { orderId: order.id, outcome: "paid", changed: true, paymentStatus: "paid", orderStatus: "processing" },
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

  it("an unknown order is NOT_FOUND; an invalid id is a validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider({ status: "open" });
    expect(await syncMayaPaymentAction({ orderId: UNKNOWN })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await syncMayaPaymentAction({ orderId: "nope" })).toMatchObject({ ok: false, code: "VALIDATION" });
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

describe("placeOrderAction with Maya (ORD-11, ORD-13, INV-02)", () => {
  async function input(qty = 2) {
    const p = await insertProduct(db, { amount: "25.00", stock: 10 });
    return { p, body: orderInput([{ productId: p.id, quantity: qty }], { paymentMethod: "maya" }) };
  }
  const stockOfProduct = async (id: string) => (await db.select().from(products).where(eq(products.id, id)))[0].stock;

  it("returns the provider's redirectUrl and stores the checkout id and url; order stays unpaid", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_new", url: "https://pay.example/co_new" });
    h.provider = prov;
    const { p, body } = await input();
    const res = await placeOrderAction(body);
    expect(res).toMatchObject({ ok: true, data: { redirectUrl: "https://pay.example/co_new" } });
    const orderId = res.ok ? res.data.orderId : "";
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row).toMatchObject({
      paymentMethod: "maya",
      mayaCheckoutId: "co_new",
      mayaCheckoutUrl: "https://pay.example/co_new",
      paymentStatus: "unpaid",
      status: "pending",
    });
    expect(await stockOfProduct(p.id)).toBe(8);
    // The checkout is built from the saved order (server prices), never from client input.
    expect(prov.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        id: orderId,
        shippingFeeCents: 0,
        items: [expect.objectContaining({ unitPriceCents: 2500, quantity: 2 })],
      }),
    );
  });

  it("ignores a tampered client price (server price 25.00 is used)", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_t", url: "https://pay.example/co_t" });
    h.provider = prov;
    const { body } = await input();
    const tampered = { ...body, items: body.items.map((i) => ({ ...i, unitPriceCents: 1, price: 0.01 })) };
    await placeOrderAction(tampered);
    const arg = prov.createCheckoutSession.mock.calls[0][0];
    expect(arg.items[0].unitPriceCents).toBe(2500);
  });

  it("if the provider throws, the order is cancelled and stock restored; the caller gets a safe CONFLICT", async () => {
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
    expect(await stockOfProduct(p.id)).toBe(10);
    const [row] = await db.select().from(orders);
    expect(row).toMatchObject({ status: "cancelled", mayaCheckoutId: null });
    expect(row.stockRestoredAt).not.toBeNull();
  });

  it("a retry with the same idempotency key reuses the stored checkout: provider called once, same redirectUrl", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_r", url: "https://pay.example/co_r" });
    h.provider = prov;
    const { body } = await input();
    const a = await placeOrderAction(body);
    const b = await placeOrderAction(body);
    expect(a.ok && a.data.redirectUrl).toBe("https://pay.example/co_r");
    expect(b.ok && b.data.redirectUrl).toBe("https://pay.example/co_r");
    expect(prov.createCheckoutSession).toHaveBeenCalledTimes(1);
  });

  it("the stored URL is reused even when the order is past the checkout life", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_old", url: "https://pay.example/co_old" });
    h.provider = prov;
    const { body } = await input();
    const first = await placeOrderAction(body);
    const orderId = first.ok ? first.data.orderId : "";
    await db.update(orders).set({ createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000) }).where(eq(orders.id, orderId));
    const again = await placeOrderAction(body);
    expect(again.ok && again.data.redirectUrl).toBe("https://pay.example/co_old");
    expect(prov.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect((await db.select().from(orders).where(eq(orders.id, orderId)))[0].status).toBe("pending");
  });

  it("lost race: returns the WINNER's url, does not cancel, keeps stock deducted, and warns", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockImplementation(async (o: { id: string }) => {
      await setMayaCheckout(db as never, o.id, "co_winner", "https://pay.example/winner");
      return { checkoutId: "co_loser", url: "https://pay.example/loser" };
    });
    h.provider = prov;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { p, body } = await input();
    const res = await placeOrderAction(body);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(res).toMatchObject({ ok: true, data: { redirectUrl: "https://pay.example/winner" } });
    const [row] = await db.select().from(orders);
    expect(row).toMatchObject({ status: "pending", mayaCheckoutId: "co_winner", mayaCheckoutUrl: "https://pay.example/winner" });
    expect(row.stockRestoredAt).toBeNull();
    expect(await stockOfProduct(p.id)).toBe(8);
  });

  it("without a configured provider a Maya order is rejected before anything is created", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = null;
    const { p, body } = await input();
    expect(await placeOrderAction(body)).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await stockOfProduct(p.id)).toBe(10);
  });

  it("COD never calls the provider and has no redirectUrl", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    h.provider = prov;
    const p = await insertProduct(db, { amount: "25.00", stock: 10 });
    const res = await placeOrderAction(orderInput([{ productId: p.id, quantity: 1 }], { paymentMethod: "cod" }));
    expect(res).toMatchObject({ ok: true });
    expect(res.ok && res.data.redirectUrl).toBeUndefined();
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
  });

  it("the retired 'stripe' payment method is a validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider(null);
    const { body } = await input();
    expect(await placeOrderAction({ ...body, paymentMethod: "stripe" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("requires a session", async () => {
    const { body } = await input();
    expect(await placeOrderAction(body)).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });

  it("a retried submission (same idempotency key) does not create a second checkout or deduct stock twice", async () => {
    h.userId = (await insertUser(db)).id;
    const prov = provider(null);
    prov.createCheckoutSession.mockResolvedValue({ checkoutId: "co_i", url: "https://pay.example/co_i" });
    h.provider = prov;
    const { p, body } = await input();
    await placeOrderAction(body);
    const again = await placeOrderAction(body);
    expect(again).toMatchObject({ ok: true });
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await stockOfProduct(p.id)).toBe(8);
  });
});
