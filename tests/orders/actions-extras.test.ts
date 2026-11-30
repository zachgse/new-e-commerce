// Order actions/queries added after the first release: guest lookup rate limiting,
// cart quote, resume Stripe payment (decisions.md "Order lifecycle notes", ORD-13, AUTH-04, D4, D11).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders } from "@/lib/db/schema";
import { createOrder, cancelOrder } from "@/features/orders/services/order-service";
import { getPayableStripeOrder, quoteCart } from "@/features/orders/services/order-queries";
import { resetRateLimits } from "@/lib/rate-limit";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, orderInput, rejection } from "../helpers/orders";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  ip: "1.1.1.1",
  userId: null as string | null,
  provider: null as null | {
    getCheckoutSession: ReturnType<typeof vi.fn>;
    expireCheckoutSession: ReturnType<typeof vi.fn>;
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
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => h.provider }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!h.userId) {
      const { UnauthorizedError } = await import("@/lib/errors");
      throw new UnauthorizedError();
    }
    return { id: h.userId, role: "customer", status: "active", isAnonymous: false };
  },
  requireAdmin: async () => {
    throw new Error("not used");
  },
}));

import {
  lookupOrderAction,
  quoteCartAction,
  resumeStripePaymentAction,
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

describe("getPayableStripeOrder", () => {
  async function stripeOrder() {
    const s = await place({ paymentMethod: "stripe" });
    await db.update(orders).set({ stripeSessionId: "cs_1" }).where(eq(orders.id, s.order.id));
    return s;
  }

  it("owner of a pending unpaid Stripe order with a session gets the session id", async () => {
    const { user, order } = await stripeOrder();
    expect(await getPayableStripeOrder(asDb(db), user.id, order.id)).toEqual({
      orderId: order.id,
      sessionId: "cs_1",
    });
  });

  it("failed payment is still payable", async () => {
    const { user, order } = await stripeOrder();
    await db.update(orders).set({ paymentStatus: "failed" }).where(eq(orders.id, order.id));
    expect((await getPayableStripeOrder(asDb(db), user.id, order.id)).sessionId).toBe("cs_1");
  });

  it("someone else's order, unknown id, and malformed id are NotFound", async () => {
    const { order } = await stripeOrder();
    const other = await insertUser(db);
    expect(await rejection(getPayableStripeOrder(asDb(db), other.id, order.id))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getPayableStripeOrder(asDb(db), other.id, UNKNOWN))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getPayableStripeOrder(asDb(db), other.id, "x"))).toBeInstanceOf(NotFoundError);
  });

  it.each([
    ["paid", { paymentStatus: "paid" as const }],
    ["refunded", { paymentStatus: "refunded" as const }],
    ["processing", { status: "processing" as const }],
    ["cancelled", { status: "cancelled" as const }],
    ["no session", { stripeSessionId: null }],
    ["cod", { paymentMethod: "cod" as const }],
  ])("non-payable state (%s) is Conflict", async (_n, patch) => {
    const { user, order } = await stripeOrder();
    await db.update(orders).set(patch).where(eq(orders.id, order.id));
    expect(await rejection(getPayableStripeOrder(asDb(db), user.id, order.id))).toBeInstanceOf(ConflictError);
  });

  it("an order cancelled through the service is Conflict", async () => {
    const { user, order } = await stripeOrder();
    await cancelOrder(asDb(db), { id: user.id, role: "customer", status: "active" }, order.id, {});
    expect(await rejection(getPayableStripeOrder(asDb(db), user.id, order.id))).toBeInstanceOf(ConflictError);
  });
});

describe("resumeStripePaymentAction", () => {
  function provider(state: unknown) {
    return { getCheckoutSession: vi.fn(async () => state), expireCheckoutSession: vi.fn() };
  }
  async function stripeOrder() {
    const s = await place({ paymentMethod: "stripe" });
    await db.update(orders).set({ stripeSessionId: "cs_9" }).where(eq(orders.id, s.order.id));
    return s;
  }

  it("requires a session", async () => {
    expect(await resumeStripePaymentAction({ orderId: UNKNOWN })).toMatchObject({
      ok: false,
      code: "UNAUTHORIZED",
    });
  });

  it("open session -> url, and the order is NOT marked paid", async () => {
    const { user, order } = await stripeOrder();
    h.userId = user.id;
    h.provider = provider({ status: "open", url: "https://pay.example/cs_9" });
    const res = await resumeStripePaymentAction({ orderId: order.id });
    expect(res).toEqual({ ok: true, data: { url: "https://pay.example/cs_9" } });
    expect(h.provider.getCheckoutSession).toHaveBeenCalledWith("cs_9");
    const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(row.paymentStatus).toBe("unpaid");
  });

  it("complete session -> conflict 'being confirmed'", async () => {
    const { user, order } = await stripeOrder();
    h.userId = user.id;
    h.provider = provider({ status: "complete" });
    const res = await resumeStripePaymentAction({ orderId: order.id });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(!res.ok && res.error).toMatch(/being confirmed/i);
  });

  it("expired session -> conflict 'expired'", async () => {
    const { user, order } = await stripeOrder();
    h.userId = user.id;
    h.provider = provider({ status: "expired" });
    const res = await resumeStripePaymentAction({ orderId: order.id });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(!res.ok && res.error).toMatch(/expired/i);
  });

  it("another customer cannot resume (NOT_FOUND) and the provider is never asked", async () => {
    const { order } = await stripeOrder();
    const other = await insertUser(db);
    h.userId = other.id;
    h.provider = provider({ status: "open", url: "https://pay.example/x" });
    expect(await resumeStripePaymentAction({ orderId: order.id })).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(h.provider.getCheckoutSession).not.toHaveBeenCalled();
  });

  it("no provider configured -> validation error", async () => {
    const { user, order } = await stripeOrder();
    h.userId = user.id;
    h.provider = null;
    expect(await resumeStripePaymentAction({ orderId: order.id })).toMatchObject({
      ok: false,
      code: "VALIDATION",
    });
  });

  it("invalid order id -> validation error", async () => {
    h.userId = (await insertUser(db)).id;
    h.provider = provider({ status: "open", url: "u" });
    expect(await resumeStripePaymentAction({ orderId: "nope" })).toMatchObject({
      ok: false,
      code: "VALIDATION",
    });
  });
});
