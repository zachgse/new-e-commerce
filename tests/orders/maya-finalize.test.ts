// Checkout-first Maya payments (D4/D6): clicking "Checkout" writes nothing; the order is
// created only by finalizeMayaCheckout once Maya (re-fetched with the secret key) says
// the payment is paid AND the checkout's signed metadata verifies (ORD-11, ORD-12, ORD-13,
// INV-02, INV-04, INV-05, INV-06, AUTH-04).
// PGlite is single-connection, so Promise.all proves the idempotency guards, not lock races;
// the real-Postgres race lives in tests/integration/concurrency.pg.test.ts.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders, products } from "@/lib/db/schema";
import { createOrder } from "@/features/orders/services/order-service";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import {
  finalizeMayaCheckout,
  prepareMayaCheckout,
  signCheckoutPayload,
  verifyCheckoutMetadata,
  type CheckoutPayload,
} from "@/features/orders/services/maya-checkout";
import type { CheckoutDetails, PaymentProvider, PaymentState } from "@/features/payments/types";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, counts, getOrder, historyOf, itemsOf, orderInput, rejection, stockOf } from "../helpers/orders";

const h = vi.hoisted(() => ({
  env: { BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234" },
}));

vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => null, PAYMENT_CURRENCY: "PHP" }));

let db: TestDb;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  h.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-1234";
});

const SHIP = { name: "Juan Dela Cruz", phone: "0917 123 4567", address: "123 Rizal Street, Manila" };

function basePayload(over: Partial<CheckoutPayload> = {}): CheckoutPayload {
  return {
    ref: randomUUID(),
    uid: randomUUID(),
    key: randomUUID(),
    email: "juan@example.com",
    ship: SHIP,
    pm: "maya",
    items: [{ id: randomUUID(), qty: 2, cents: 5000 }],
    fee: 500,
    total: 10500,
    iat: 1_700_000_000_000,
    ...over,
  };
}

function mkProvider(opts: {
  state: PaymentState | (() => PaymentState);
  checkout?: CheckoutDetails | null | (() => CheckoutDetails | null);
}) {
  return {
    name: "maya" as const,
    createCheckoutSession: vi.fn(),
    getPaymentState: vi.fn(async () => (typeof opts.state === "function" ? opts.state() : opts.state)),
    getCheckout: vi.fn(async () => (typeof opts.checkout === "function" ? opts.checkout() : (opts.checkout ?? null))),
    getPaymentReference: vi.fn(async (): Promise<string | null> => null),
  } satisfies PaymentProvider & Record<string, unknown>;
}

/** A paid Maya checkout for 2 x 50.00 + 5.00 shipping = 105.00, with valid signed metadata. */
async function paidCheckout(
  over: {
    stock?: number;
    payload?: Partial<CheckoutPayload>;
    state?: Partial<Extract<PaymentState, { status: "paid" }>>;
    metadata?: unknown;
    referenceNumber?: string | null;
    userId?: string;
  } = {},
) {
  const user = over.userId ? { id: over.userId } : await insertUser(db);
  const product = await insertProduct(db, { name: "Gadget", amount: "50.00", stock: over.stock ?? 10 });
  const payload = basePayload({
    uid: user.id,
    items: [{ id: product.id, qty: 2, cents: 5000 }],
    ...over.payload,
  });
  const provider = mkProvider({
    state: { status: "paid", amountCents: payload.total, currency: "PHP", paidCount: 1, paymentId: "co_1", ...over.state },
    checkout: {
      checkoutId: "co_1",
      referenceNumber: over.referenceNumber === undefined ? payload.ref : over.referenceNumber,
      metadata: over.metadata === undefined ? signCheckoutPayload(payload) : over.metadata,
      createdAt: null,
    },
  });
  return { user, product, payload, provider, reference: payload.ref };
}

const quiet = () => {
  const e = vi.spyOn(console, "error").mockImplementation(() => {});
  const w = vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => {
    e.mockRestore();
    w.mockRestore();
  };
};

// ------------------------------------------------------------------- signing

describe("signCheckoutPayload / verifyCheckoutMetadata", () => {
  it("round-trips a signed payload", () => {
    const payload = basePayload({ notes: "leave at the gate" });
    const meta = signCheckoutPayload(payload);
    expect(meta).toMatchObject({ v: 1, p: payload });
    expect(meta.sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyCheckoutMetadata(meta)).toEqual(payload);
  });

  it("survives a JSON round-trip (what Maya stores) and property reordering", () => {
    const payload = basePayload();
    const meta = JSON.parse(JSON.stringify(signCheckoutPayload(payload)));
    const reordered = { sig: meta.sig, p: Object.fromEntries(Object.entries(meta.p).reverse()), v: 1 };
    expect(verifyCheckoutMetadata(meta)).toEqual(payload);
    expect(verifyCheckoutMetadata(reordered)).toEqual(payload);
  });

  it.each([
    ["a changed unit price", (p: CheckoutPayload) => ({ ...p, items: [{ ...p.items[0], cents: 1 }] })],
    ["a changed quantity", (p: CheckoutPayload) => ({ ...p, items: [{ ...p.items[0], qty: 99 }] })],
    ["a changed total", (p: CheckoutPayload) => ({ ...p, total: 1 })],
    ["a swapped customer", (p: CheckoutPayload) => ({ ...p, uid: randomUUID() })],
    ["a changed address", (p: CheckoutPayload) => ({ ...p, ship: { ...p.ship, address: "Elsewhere" } })],
    ["an added field", (p: CheckoutPayload) => ({ ...p, extra: true })],
  ])("a tampered payload (%s) is rejected", (_n, mutate) => {
    const meta = signCheckoutPayload(basePayload());
    expect(verifyCheckoutMetadata({ ...meta, p: mutate(meta.p) })).toBeNull();
  });

  it("a wrong, zeroed or non-hex signature is rejected", () => {
    const meta = signCheckoutPayload(basePayload());
    const flipped = (meta.sig[0] === "a" ? "b" : "a") + meta.sig.slice(1);
    expect(verifyCheckoutMetadata({ ...meta, sig: flipped })).toBeNull();
    expect(verifyCheckoutMetadata({ ...meta, sig: "0".repeat(64) })).toBeNull();
    expect(verifyCheckoutMetadata({ ...meta, sig: "zz".repeat(32) })).toBeNull();
    expect(verifyCheckoutMetadata({ ...meta, sig: meta.sig.slice(0, 62) })).toBeNull();
    expect(verifyCheckoutMetadata({ ...meta, sig: undefined })).toBeNull();
  });

  it("metadata signed with a different secret is rejected (and the key is derived from the secret)", () => {
    const payload = basePayload();
    const meta = signCheckoutPayload(payload);
    h.env.BETTER_AUTH_SECRET = "another-secret-another-secret-12345678";
    expect(verifyCheckoutMetadata(meta)).toBeNull();
    const forged = signCheckoutPayload({ ...payload, total: 1 });
    h.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-1234";
    expect(verifyCheckoutMetadata(forged)).toBeNull();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "metadata"],
    ["a number", 7],
    ["an array", []],
    ["an empty object", {}],
    ["a wrong version", { v: 2, p: {}, sig: "0".repeat(64) }],
    ["missing p", { v: 1, sig: "0".repeat(64) }],
    ["missing sig", { v: 1, p: basePayload() }],
  ])("malformed metadata (%s) -> null", (_n, meta) => {
    expect(verifyCheckoutMetadata(meta)).toBeNull();
  });

  it("a correctly signed but structurally invalid payload is rejected", () => {
    const bad = signCheckoutPayload({ ...basePayload(), pm: "cod" } as unknown as CheckoutPayload);
    expect(verifyCheckoutMetadata(bad)).toBeNull();
    const negQty = signCheckoutPayload(basePayload({ items: [{ id: randomUUID(), qty: 0, cents: 100 }] }));
    expect(verifyCheckoutMetadata(negQty)).toBeNull();
    const noItems = signCheckoutPayload(basePayload({ items: [] }));
    expect(verifyCheckoutMetadata(noItems)).toBeNull();
  });
});

// -------------------------------------------------------- prepareMayaCheckout

describe("prepareMayaCheckout writes nothing (D4/D6)", () => {
  const customer = (u: { id: string }) => ({ id: u.id, role: "customer" as const, status: "active" as const });
  const okProvider = () => {
    const p = mkProvider({ state: { status: "open" } });
    p.createCheckoutSession.mockResolvedValue({ checkoutId: "co_new", url: "https://pay.example/co_new" });
    return p;
  };

  it("passes verifiable metadata with server prices, a fresh uuid reference, and writes no rows", async () => {
    const user = await insertUser(db);
    const product = await insertProduct(db, { amount: "25.00", stock: 10 });
    const prov = okProvider();
    const input = orderInput([{ productId: product.id, quantity: 3 }], { paymentMethod: "maya", notes: "hi" });
    const res = await prepareMayaCheckout(asDb(db), customer(user), input, { shippingFeeCents: 500 }, prov);
    expect(res.redirectUrl).toBe("https://pay.example/co_new");
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, product.id)).toBe(10);

    const arg = prov.createCheckoutSession.mock.calls[0][0];
    expect(arg.id).toBe(res.reference);
    expect(arg.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(arg.shippingFeeCents).toBe(500);
    expect(arg.items).toEqual([expect.objectContaining({ unitPriceCents: 2500, quantity: 3 })]);
    expect(verifyCheckoutMetadata(arg.metadata)).toMatchObject({
      ref: arg.id,
      uid: user.id,
      key: input.idempotencyKey,
      email: "juan@example.com",
      ship: SHIP,
      notes: "hi",
      items: [{ id: product.id, qty: 3, cents: 2500 }],
      fee: 500,
      total: 8000,
    });
  });

  it("a second click makes a different reference; still nothing is written", async () => {
    const user = await insertUser(db);
    const product = await insertProduct(db, { amount: "25.00", stock: 10 });
    const prov = okProvider();
    const input = orderInput([{ productId: product.id, quantity: 1 }], { paymentMethod: "maya" });
    const a = await prepareMayaCheckout(asDb(db), customer(user), input, { shippingFeeCents: 0 }, prov);
    const b = await prepareMayaCheckout(asDb(db), customer(user), input, { shippingFeeCents: 0 }, prov);
    expect(a.reference).not.toBe(b.reference);
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
  });

  it("unavailable and short-stock lines raise the same field errors as createOrder, without calling Maya", async () => {
    const user = await insertUser(db);
    const archived = await insertProduct(db, { stock: 5, status: "archived" });
    const scarce = await insertProduct(db, { stock: 2 });
    const prov = okProvider();
    const err = await rejection(
      prepareMayaCheckout(
        asDb(db),
        customer(user),
        orderInput(
          [
            { productId: archived.id, quantity: 1 },
            { productId: scarce.id, quantity: 3 },
          ],
          { paymentMethod: "maya" },
        ),
        { shippingFeeCents: 0 },
        prov,
      ),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.fieldErrors).toEqual({
      [`items.${archived.id}`]: "unavailable",
      [`items.${scarce.id}`]: "stock:2",
    });
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
  });

  it("a provider failure becomes a ConflictError with no detail and nothing written", async () => {
    const user = await insertUser(db);
    const product = await insertProduct(db, { stock: 4 });
    const prov = mkProvider({ state: { status: "open" } });
    prov.createCheckoutSession.mockRejectedValue(new Error("Maya POST -> 401: pk-live-secret"));
    const restore = quiet();
    const err = await rejection(
      prepareMayaCheckout(
        asDb(db),
        customer(user),
        orderInput([{ productId: product.id, quantity: 1 }], { paymentMethod: "maya" }),
        { shippingFeeCents: 0 },
        prov,
      ),
    );
    restore();
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).not.toContain("pk-live");
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, product.id)).toBe(4);
  });

  it("a deactivated account is forbidden and a non-maya method is a validation error", async () => {
    const user = await insertUser(db);
    const product = await insertProduct(db, { stock: 4 });
    const prov = okProvider();
    const input = orderInput([{ productId: product.id, quantity: 1 }], { paymentMethod: "maya" });
    expect(
      await rejection(
        prepareMayaCheckout(asDb(db), { ...customer(user), status: "deactivated" } as never, input, { shippingFeeCents: 0 }, prov),
      ),
    ).toBeInstanceOf(ForbiddenError);
    const cod = orderInput([{ productId: product.id, quantity: 1 }], { paymentMethod: "cod" });
    expect(await rejection(prepareMayaCheckout(asDb(db), customer(user), cod, { shippingFeeCents: 0 }, prov))).toBeInstanceOf(
      ValidationError,
    );
    expect(prov.createCheckoutSession).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------- finalizeMayaCheckout

describe("finalizeMayaCheckout: paid creates the order", () => {
  it("creates exactly one order with id = reference, processing + paid, stock deducted, snapshots, history", async () => {
    const c = await paidCheckout({ stock: 10, payload: { notes: "ring twice" } });
    const r = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    expect(r).toEqual({ outcome: "paid", changed: true, stockRestored: false, stockDeducted: true, orderId: c.reference });

    const all = await db.select().from(orders);
    expect(all).toHaveLength(1);
    const o = await getOrder(db, c.reference);
    expect(o).toMatchObject({
      id: c.reference,
      userId: c.user.id,
      status: "processing",
      paymentStatus: "paid",
      paymentMethod: "maya",
      mayaCheckoutId: "co_1",
      subtotal: "100.00",
      shippingFee: "5.00",
      discountAmount: "0.00",
      totalAmount: "105.00",
      contactEmail: "juan@example.com",
      shippingName: SHIP.name,
      shippingPhone: SHIP.phone,
      shippingAddress: SHIP.address,
      notes: "ring twice",
      idempotencyKey: c.payload.key,
      stockDeducted: true,
    });
    expect(await stockOf(db, c.product.id)).toBe(8);

    const items = await itemsOf(db, c.reference);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      productId: c.product.id,
      productName: "Gadget",
      unitPrice: "50.00",
      quantity: 2,
      lineTotal: "100.00",
    });

    const hist = await historyOf(db, c.reference);
    expect(hist.map((x) => x.status).sort()).toEqual(["pending", "processing"]);
    const sys = hist.find((x) => x.status === "processing");
    expect(sys?.changedBy).toBeNull();
    expect(sys?.note).toBe("Payment confirmed by Maya; order is now being processed.");
    expect(hist.find((x) => x.status === "pending")?.changedBy).toBe(c.user.id);
  });

  it("the item snapshot keeps the signed price even if the catalog price changed after checkout (ORD-13)", async () => {
    const c = await paidCheckout();
    await db.update(products).set({ amount: "999.00", name: "Renamed" }).where(eq(products.id, c.product.id));
    await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    const [item] = await itemsOf(db, c.reference);
    expect(item).toMatchObject({ unitPrice: "50.00", lineTotal: "100.00" });
    expect((await getOrder(db, c.reference)).totalAmount).toBe("105.00");
  });

  it("calling it twice (sequentially) creates one order and deducts stock once", async () => {
    const c = await paidCheckout({ stock: 10 });
    const first = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    const second = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    expect(first.outcome).toBe("paid");
    expect(first.stockDeducted).toBe(true);
    expect(second.stockDeducted).toBe(false);
    expect(second.changed).toBe(false);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await stockOf(db, c.product.id)).toBe(8);
    expect(await historyOf(db, c.reference)).toHaveLength(2);
  });

  it("webhook + success page in parallel (Promise.all) create one order and deduct stock once", async () => {
    const c = await paidCheckout({ stock: 10 });
    const results = await Promise.all([1, 2, 3, 4].map(() => finalizeMayaCheckout(asDb(db), c.reference, c.provider)));
    expect(results.filter((r) => r.stockDeducted)).toHaveLength(1);
    expect(results.filter((r) => r.changed && r.outcome === "paid")).toHaveLength(1);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await itemsOf(db, c.reference)).toHaveLength(1);
    expect(await stockOf(db, c.product.id)).toBe(8);
    expect(await historyOf(db, c.reference)).toHaveLength(2);
  });

  it("buying the last units leaves stock at exactly 0, never negative", async () => {
    const c = await paidCheckout({ stock: 2 });
    expect((await finalizeMayaCheckout(asDb(db), c.reference, c.provider)).outcome).toBe("paid");
    expect(await stockOf(db, c.product.id)).toBe(0);
  });

  it("paid with no provider (Maya disabled) is ignored", async () => {
    const c = await paidCheckout();
    expect((await finalizeMayaCheckout(asDb(db), c.reference, null)).outcome).toBe("ignored");
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
  });

  it("a Maya API error propagates and writes nothing", async () => {
    const c = await paidCheckout();
    const boom = mkProvider({ state: () => { throw new Error("maya down"); } });
    await expect(finalizeMayaCheckout(asDb(db), c.reference, boom)).rejects.toThrow("maya down");
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
  });
});

describe("finalizeMayaCheckout: not paid writes nothing", () => {
  it.each(["open", "failed", "expired"] as const)("%s -> no order, no stock change, checkout never read", async (status) => {
    const c = await paidCheckout({ stock: 10 });
    const prov = mkProvider({ state: { status } });
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    expect(r).toEqual({ outcome: status, changed: false, stockRestored: false, stockDeducted: false });
    expect(prov.getCheckout).not.toHaveBeenCalled();
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, c.product.id)).toBe(10);
  });
});

describe("finalizeMayaCheckout: forged or inconsistent checkouts create nothing", () => {
  const nothing = async (productId: string, stock = 10) => {
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, productId)).toBe(stock);
  };

  it("unsigned / wrongly signed / missing metadata -> invalid", async () => {
    for (const metadata of [null, { v: 1, p: basePayload(), sig: "0".repeat(64) }, "junk"]) {
      const c = await paidCheckout({ metadata });
      const restore = quiet();
      const r = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
      restore();
      expect(r).toMatchObject({ outcome: "invalid", changed: false, stockDeducted: false });
      await nothing(c.product.id);
    }
  });

  it("a tampered signed payload (cheaper price, total also lowered) -> invalid", async () => {
    const c = await paidCheckout();
    const signed = signCheckoutPayload(c.payload);
    const forged = { ...signed, p: { ...signed.p, items: [{ ...signed.p.items[0], cents: 100 }], total: 700 } };
    const prov = mkProvider({
      state: { status: "paid", amountCents: 700, currency: "PHP", paymentId: "co_1" },
      checkout: { checkoutId: "co_1", referenceNumber: c.reference, metadata: forged, createdAt: null },
    });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    restore();
    expect(r.outcome).toBe("invalid");
    await nothing(c.product.id);
  });

  it("a paid checkout whose requestReferenceNumber differs from the reference -> invalid", async () => {
    const c = await paidCheckout({ referenceNumber: randomUUID() });
    const restore = quiet();
    expect((await finalizeMayaCheckout(asDb(db), c.reference, c.provider)).outcome).toBe("invalid");
    restore();
    await nothing(c.product.id);
  });

  it("a signed payload that names a different reference (replayed metadata) -> invalid", async () => {
    const other = basePayload();
    const c = await paidCheckout({ metadata: signCheckoutPayload(other) });
    const restore = quiet();
    expect((await finalizeMayaCheckout(asDb(db), c.reference, c.provider)).outcome).toBe("invalid");
    restore();
    await nothing(c.product.id);
  });

  it("a missing checkout (404) or a paid state without a payment id -> invalid", async () => {
    const c = await paidCheckout();
    const noCheckout = mkProvider({
      state: { status: "paid", amountCents: c.payload.total, currency: "PHP", paymentId: "co_1" },
      checkout: null,
    });
    const noId = mkProvider({ state: { status: "paid", amountCents: c.payload.total, currency: "PHP" } });
    const restore = quiet();
    expect((await finalizeMayaCheckout(asDb(db), c.reference, noCheckout)).outcome).toBe("invalid");
    expect((await finalizeMayaCheckout(asDb(db), c.reference, noId)).outcome).toBe("invalid");
    restore();
    expect(noId.getCheckout).not.toHaveBeenCalled();
    await nothing(c.product.id);
  });

  it("fee + items != total in the signed payload -> invalid", async () => {
    const c = await paidCheckout({ payload: { total: 10000 } }); // items 10000 + fee 500 = 10500
    const restore = quiet();
    expect((await finalizeMayaCheckout(asDb(db), c.reference, c.provider)).outcome).toBe("invalid");
    restore();
    await nothing(c.product.id);
  });

  it.each([
    ["Maya charged less", { amountCents: 10499 }],
    ["Maya charged more", { amountCents: 10501 }],
    ["wrong currency", { currency: "USD" }],
    ["empty currency", { currency: "" }],
  ] as const)("%s -> amount_mismatch", async (_n, state) => {
    const c = await paidCheckout({ state });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    restore();
    expect(r).toMatchObject({ outcome: "amount_mismatch", changed: false, stockDeducted: false });
    await nothing(c.product.id);
  });

  it("the currency check is case-insensitive", async () => {
    const c = await paidCheckout({ state: { currency: "php" } });
    expect((await finalizeMayaCheckout(asDb(db), c.reference, c.provider)).outcome).toBe("paid");
  });
});

describe("finalizeMayaCheckout: sold out (INV-04, INV-05)", () => {
  it("stock short at payment time -> cancelled + paid, stock unchanged, refund note", async () => {
    const c = await paidCheckout({ stock: 10 });
    await db.update(products).set({ stock: 1 }).where(eq(products.id, c.product.id));
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    restore();
    expect(r).toEqual({ outcome: "sold_out", changed: true, stockRestored: false, stockDeducted: false, orderId: c.reference });
    expect(await getOrder(db, c.reference)).toMatchObject({
      status: "cancelled",
      paymentStatus: "paid",
      stockDeducted: false,
      totalAmount: "105.00",
    });
    expect(await stockOf(db, c.product.id)).toBe(1);
    const hist = await historyOf(db, c.reference);
    expect(hist.find((x) => x.status === "cancelled")?.note).toMatch(/refund/i);
    expect(hist.some((x) => x.status === "processing")).toBe(false);
    expect(await itemsOf(db, c.reference)).toHaveLength(1);
  });

  it("a product deleted after checkout -> cancelled + paid with a refund note, no stock touched", async () => {
    const c = await paidCheckout({ stock: 10 });
    await db.delete(products).where(eq(products.id, c.product.id));
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    restore();
    expect(r.outcome).toBe("sold_out");
    expect(await getOrder(db, c.reference)).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
    expect((await historyOf(db, c.reference)).find((x) => x.status === "cancelled")?.note).toMatch(/no longer available/);
  });

  it("repeating a sold-out finalize adds no second note and never restocks", async () => {
    const c = await paidCheckout({ stock: 10 });
    await db.update(products).set({ stock: 0 }).where(eq(products.id, c.product.id));
    const restore = quiet();
    await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    const again = await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    restore();
    expect(again.changed).toBe(false);
    expect(again.stockRestored).toBe(false);
    expect(await stockOf(db, c.product.id)).toBe(0);
    expect(await historyOf(db, c.reference)).toHaveLength(2);
  });

  it("two paid checkouts racing for the last unit: one order is processing, the other cancelled + paid; stock never negative", async () => {
    const product = await insertProduct(db, { amount: "50.00", stock: 2 });
    const mk = async () => {
      const user = await insertUser(db);
      const payload = basePayload({ uid: user.id, items: [{ id: product.id, qty: 2, cents: 5000 }] });
      const provider = mkProvider({
        state: { status: "paid", amountCents: payload.total, currency: "PHP", paymentId: `co_r_${payload.ref}` },
        checkout: { checkoutId: `co_r_${payload.ref}`, referenceNumber: payload.ref, metadata: signCheckoutPayload(payload), createdAt: null },
      });
      return { payload, provider };
    };
    const [a, b] = [await mk(), await mk()];
    const restore = quiet();
    await Promise.all([
      finalizeMayaCheckout(asDb(db), a.payload.ref, a.provider),
      finalizeMayaCheckout(asDb(db), b.payload.ref, b.provider),
    ]);
    restore();
    const statuses = [(await getOrder(db, a.payload.ref)).status, (await getOrder(db, b.payload.ref)).status].sort();
    expect(statuses).toEqual(["cancelled", "processing"]);
    expect(await stockOf(db, product.id)).toBe(0);
  });
});

describe("finalizeMayaCheckout: duplicate payments", () => {
  it("a second paid checkout of the same attempt (same user + idempotency key) makes no second order; one refund note on the winner", async () => {
    const winner = await paidCheckout({ stock: 10 });
    const second = basePayload({
      uid: winner.user.id,
      key: winner.payload.key,
      items: winner.payload.items,
    });
    const prov2 = mkProvider({
      state: { status: "paid", amountCents: second.total, currency: "PHP", paymentId: "co_2" },
      checkout: { checkoutId: "co_2", referenceNumber: second.ref, metadata: signCheckoutPayload(second), createdAt: null },
    });
    await finalizeMayaCheckout(asDb(db), winner.reference, winner.provider);
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), second.ref, prov2);
    expect(r).toEqual({
      outcome: "duplicate_checkout",
      changed: true,
      stockRestored: false,
      stockDeducted: false,
      orderId: winner.reference,
    });
    // Idempotent on repeat.
    const again = await finalizeMayaCheckout(asDb(db), second.ref, prov2);
    restore();
    expect(again).toMatchObject({ outcome: "duplicate_checkout", changed: false, orderId: winner.reference });

    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await getOrder(db, second.ref)).toBeUndefined();
    expect(await stockOf(db, winner.product.id)).toBe(8);
    const notes = (await historyOf(db, winner.reference)).filter((x) => x.note?.includes(second.ref));
    expect(notes).toHaveLength(1);
    expect(notes[0].note).toBe(
      `Maya reported a paid checkout (reference ${second.ref}) from the same checkout attempt as this order, so no separate order was created; an admin must refund that payment.`,
    );
    expect(notes[0].changedBy).toBeNull();
  });

  it("both checkouts of one attempt finalized in parallel still yield one order, one deduction, one note", async () => {
    const a = await paidCheckout({ stock: 10 });
    const b = basePayload({ uid: a.user.id, key: a.payload.key, items: a.payload.items });
    const provB = mkProvider({
      state: { status: "paid", amountCents: b.total, currency: "PHP", paymentId: "co_b" },
      checkout: { checkoutId: "co_b", referenceNumber: b.ref, metadata: signCheckoutPayload(b), createdAt: null },
    });
    const restore = quiet();
    await Promise.all([finalizeMayaCheckout(asDb(db), a.reference, a.provider), finalizeMayaCheckout(asDb(db), b.ref, provB)]);
    restore();
    const all = await db.select().from(orders);
    expect(all).toHaveLength(1);
    expect(await stockOf(db, a.product.id)).toBe(8);
    const refundNotes = (await historyOf(db, all[0].id)).filter((x) => /refund/i.test(x.note ?? ""));
    expect(refundNotes).toHaveLength(1);
  });

  it("paidCount 2 on one reference -> order created once with a single duplicate-payment note, idempotent", async () => {
    const c = await paidCheckout({ state: { paidCount: 2 } });
    await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    await finalizeMayaCheckout(asDb(db), c.reference, c.provider, { recheckSettled: true });
    const dup = (await historyOf(db, c.reference)).filter((x) => /2 successful payments/.test(x.note ?? ""));
    expect(dup).toHaveLength(1);
    expect(dup[0].note).toMatch(/refund/i);
    expect(await stockOf(db, c.product.id)).toBe(8);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("a later webhook with recheckSettled that finds a second payment flags the existing order once", async () => {
    const c = await paidCheckout();
    await finalizeMayaCheckout(asDb(db), c.reference, c.provider);
    const second = mkProvider({ state: { status: "paid", amountCents: 10500, currency: "PHP", paidCount: 2, paymentId: "co_1" } });
    const r1 = await finalizeMayaCheckout(asDb(db), c.reference, second, { recheckSettled: true });
    const r2 = await finalizeMayaCheckout(asDb(db), c.reference, second, { recheckSettled: true });
    expect(r1.outcome).toBe("duplicate_payment");
    expect(r2.changed).toBe(false);
    expect((await historyOf(db, c.reference)).filter((x) => /2 successful payments/.test(x.note ?? ""))).toHaveLength(1);
    expect(await stockOf(db, c.product.id)).toBe(8);
  });
});

describe("finalizeMayaCheckout: an existing (legacy) order uses the reconcile path", () => {
  it("an unpaid legacy maya order is marked paid by reconcile; no new order, no extra deduction", async () => {
    const customer = await insertUser(db);
    const product = await insertProduct(db, { amount: "50.00", stock: 10 });
    const placed = await createOrder(
      asDb(db),
      customer,
      orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: "maya" }),
      { shippingFeeCents: 0 },
    );
    const prov = mkProvider({ state: { status: "paid", amountCents: 10000, currency: "PHP", paymentId: "co_l" } });
    const r = await finalizeMayaCheckout(asDb(db), placed.orderId, prov);
    expect(r).toMatchObject({ outcome: "paid", changed: true, stockDeducted: false, orderId: placed.orderId });
    expect(prov.getCheckout).not.toHaveBeenCalled();
    expect(await getOrder(db, placed.orderId)).toMatchObject({ status: "processing", paymentStatus: "paid" });
    expect(await stockOf(db, product.id)).toBe(8);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("an existing order with an open payment and a legacy failed payment keep the old behaviour (failed -> cancelled + restock)", async () => {
    const customer = await insertUser(db);
    const product = await insertProduct(db, { amount: "50.00", stock: 10 });
    const placed = await createOrder(
      asDb(db),
      customer,
      orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: "maya" }),
      { shippingFeeCents: 0 },
    );
    const open = await finalizeMayaCheckout(asDb(db), placed.orderId, mkProvider({ state: { status: "open" } }));
    expect(open).toMatchObject({ outcome: "open", changed: false });
    const failed = await finalizeMayaCheckout(asDb(db), placed.orderId, mkProvider({ state: { status: "failed" } }));
    expect(failed).toMatchObject({ outcome: "failed", changed: true, stockRestored: true });
    expect(await stockOf(db, product.id)).toBe(10);
  });
});

describe("finalizeMayaCheckout: several paid payments for one reference", () => {
  const pay = (id: string, amountCents: number, currency = "PHP") => ({ id, amountCents, currency });
  function multi(
    c: Awaited<ReturnType<typeof paidCheckout>>,
    payments: { id: string; amountCents: number; currency: string }[],
    checkouts: Record<string, CheckoutDetails | null>,
  ) {
    const p = mkProvider({
      state: { status: "paid", amountCents: payments[0].amountCents, currency: "PHP", paidCount: payments.length, paidPayments: payments },
    });
    p.getCheckout.mockImplementation(async (...args: unknown[]) => checkouts[args[0] as string] ?? null);
    return p;
  }
  const real = (c: Awaited<ReturnType<typeof paidCheckout>>, id = "co_real"): CheckoutDetails => ({
    checkoutId: id,
    referenceNumber: c.reference,
    metadata: signCheckoutPayload(c.payload),
    createdAt: null,
  });

  it("a stranger's unsigned checkout listed first is skipped; the order is created from the valid one", async () => {
    const c = await paidCheckout({ stock: 10 });
    const stranger: CheckoutDetails = { checkoutId: "co_evil", referenceNumber: c.reference, metadata: { anything: 1 }, createdAt: null };
    const prov = multi(c, [pay("co_evil", 1), pay("co_real", c.payload.total)], { co_evil: stranger, co_real: real(c) });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    restore();
    expect(r).toMatchObject({ outcome: "paid", changed: true, stockDeducted: true });
    expect(await getOrder(db, c.reference)).toMatchObject({ status: "processing", paymentStatus: "paid", mayaCheckoutId: "co_real" });
    expect(await stockOf(db, c.product.id)).toBe(8);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("a stranger's checkout with another reference or a missing checkout is skipped too", async () => {
    const c = await paidCheckout();
    const prov = multi(c, [pay("co_a", 5), pay("co_b", 5), pay("co_real", c.payload.total)], {
      co_a: { checkoutId: "co_a", referenceNumber: randomUUID(), metadata: signCheckoutPayload(c.payload), createdAt: null },
      co_b: null,
      co_real: real(c),
    });
    expect((await finalizeMayaCheckout(asDb(db), c.reference, prov)).outcome).toBe("paid");
  });

  it("none valid -> invalid, nothing written", async () => {
    const c = await paidCheckout({ stock: 10 });
    const bad = (id: string): CheckoutDetails => ({ checkoutId: id, referenceNumber: c.reference, metadata: null, createdAt: null });
    const prov = multi(c, [pay("co_1", 1), pay("co_2", 2)], { co_1: bad("co_1"), co_2: bad("co_2") });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    restore();
    expect(r).toMatchObject({ outcome: "invalid", changed: false, stockDeducted: false });
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, c.product.id)).toBe(10);
  });

  it("validly signed but every payment has the wrong amount -> amount_mismatch, nothing written", async () => {
    const c = await paidCheckout({ stock: 10 });
    const prov = multi(c, [pay("co_real", 1), pay("co_other", c.payload.total, "USD")], { co_real: real(c), co_other: real(c, "co_other") });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    restore();
    expect(r.outcome).toBe("amount_mismatch");
    expect(await counts(db)).toEqual({ orders: 0, items: 0, history: 0 });
    expect(await stockOf(db, c.product.id)).toBe(10);
  });

  it("a later valid payment still wins after an earlier amount mismatch", async () => {
    const c = await paidCheckout();
    const prov = multi(c, [pay("co_real", 1), pay("co_good", c.payload.total)], { co_real: real(c), co_good: real(c, "co_good") });
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.reference, prov);
    restore();
    expect(r.outcome).toBe("paid");
    expect((await getOrder(db, c.reference)).mayaCheckoutId).toBe("co_good");
  });
});

describe("verifyCheckoutMetadata resists hostile input (no throw)", () => {
  const nest = (depth: number, leaf: unknown = 1) => {
    let v: unknown = leaf;
    for (let i = 0; i < depth; i++) v = [v];
    return v;
  };
  const nestObj = (depth: number) => {
    let v: unknown = { a: 1 };
    for (let i = 0; i < depth; i++) v = { a: v };
    return v;
  };

  it("100k-level nested arrays and objects in p, or as the whole metadata, return null", () => {
    const sig = "0".repeat(64);
    for (const hostile of [nest(100_000), nestObj(100_000)]) {
      expect(() => verifyCheckoutMetadata({ v: 1, p: hostile, sig })).not.toThrow();
      expect(verifyCheckoutMetadata({ v: 1, p: hostile, sig })).toBeNull();
      expect(verifyCheckoutMetadata(hostile)).toBeNull();
    }
  });

  it("deep nesting inside an otherwise valid signed payload returns null", () => {
    const meta = signCheckoutPayload(basePayload());
    expect(verifyCheckoutMetadata({ ...meta, p: { ...meta.p, notes: nest(100_000) } })).toBeNull();
  });

  it("other junk (cycles, bigint, symbols, functions, huge strings, __proto__) returns null without throwing", () => {
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    const junk: unknown[] = [
      { v: 1, p: cyc, sig: "0".repeat(64) },
      { v: 1, p: BigInt(10), sig: "0".repeat(64) },
      { v: 1, p: Symbol("x"), sig: "0".repeat(64) },
      { v: 1, p: () => 1, sig: "0".repeat(64) },
      { v: 1, p: "x".repeat(5_000_000), sig: "0".repeat(64) },
      JSON.parse('{"v":1,"p":{"__proto__":{"admin":true}},"sig":"' + "0".repeat(64) + '"}'),
      Symbol("meta"),
      () => 1,
      BigInt(10),
    ];
    for (const j of junk) {
      expect(() => verifyCheckoutMetadata(j)).not.toThrow();
      expect(verifyCheckoutMetadata(j)).toBeNull();
    }
  });
});
