// D18: emails are sent after commit, exactly once per real transition, never on idempotent repeats,
// and a failing/throwing sender never changes the service result.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import {
  cancelOrder,
  createOrder,
  markOrderPaidByMaya,
  reconcileMayaPayment,
  updateOrderStatus,
  updatePaymentStatus,
} from "@/features/orders/services/order-service";
import {
  finalizeMayaCheckout,
  signCheckoutPayload,
  type CheckoutPayload,
} from "@/features/orders/services/maya-checkout";
import type { CheckoutDetails, PaymentProvider, PaymentState } from "@/features/payments/types";
import { eq } from "drizzle-orm";
import { orders, products } from "@/lib/db/schema";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, orderInput } from "../helpers/orders";

type Sent = { to: string; subject: string; html: string; text: string; seen?: unknown };
const h = vi.hoisted(() => ({
  env: {
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
    BETTER_AUTH_URL: "http://localhost:3000",
  } as Record<string, string | undefined>,
  send: undefined as unknown as ReturnType<typeof vi.fn>,
  enabled: true,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));
vi.mock("@/lib/email", () => ({
  getEmailSender: () => (h.enabled ? { send: h.send } : null),
}));
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => null, PAYMENT_CURRENCY: "PHP" }));

let db: TestDb;
let close: () => Promise<void>;
/** Set per test: what the order looked like in the db at the moment the email was sent. */
let observe: ((m: Sent) => Promise<unknown>) | null = null;
let observed: unknown[] = [];

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  h.enabled = true;
  observed = [];
  observe = null;
  h.send = vi.fn(async (m: Sent) => {
    if (observe) observed.push(await observe(m));
  });
});

const sent = () => h.send.mock.calls.map((c) => c[0] as Sent);
const quiet = () => {
  const e = vi.spyOn(console, "error").mockImplementation(() => {});
  const w = vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => {
    e.mockRestore();
    w.mockRestore();
  };
};

async function seed(over: Parameters<typeof insertOrder>[2] = {}) {
  const admin = await insertUser(db, { role: "admin" });
  const customer = await insertUser(db);
  const o = await insertOrder(db, customer.id, over);
  return { o, customer, actor: { id: admin.id, role: "admin" as const, status: "active" } };
}

/** A real maya order via createOrder (stock deducted), 2 x 50.00. */
async function mayaOrder() {
  const customer = await insertUser(db);
  const product = await insertProduct(db, { amount: "50.00", stock: 10 });
  const placed = await createOrder(
    asDb(db),
    customer,
    orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: "maya" }),
    { shippingFeeCents: 0 },
  );
  return { customer, product, orderId: placed.orderId };
}
const ev = (orderId: string) => ({ orderId, amountCents: 10000, currency: "PHP" });

describe("cancel hook", () => {
  it("one cancelled email per real cancel, none on the repeat; sent after commit", async () => {
    const { o, customer } = await seed({ status: "pending" });
    observe = async () => (await getOrder(db, o.id)).status;
    const r1 = await cancelOrder(asDb(db), { id: customer.id, role: "customer", status: "active" }, o.id, { reason: "Changed my mind" });
    expect(r1.changed).toBe(true);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].subject).toMatch(/cancel/i);
    expect(sent()[0].text).toContain("Changed my mind");
    expect(sent()[0].to).toBe("c@example.com");
    expect(observed).toEqual(["cancelled"]);
    const r2 = await cancelOrder(asDb(db), { id: customer.id, role: "customer", status: "active" }, o.id);
    expect(r2.changed).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("admin cancel via updateOrderStatus sends once; repeat sends nothing", async () => {
    const { o, actor } = await seed({ status: "processing", paymentStatus: "paid" });
    await updateOrderStatus(asDb(db), actor, o.id, "cancelled", "Out of stock");
    await updateOrderStatus(asDb(db), actor, o.id, "cancelled");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].text).toMatch(/refund/i);
  });

  it("no email for a cancel that is rejected (illegal transition)", async () => {
    const { o, actor } = await seed({ status: "delivered" });
    await expect(updateOrderStatus(asDb(db), actor, o.id, "cancelled")).rejects.toBeTruthy();
    expect(sent()).toHaveLength(0);
  });

  it("a throwing sender does not change the cancel result or roll it back", async () => {
    const restore = quiet();
    h.send.mockRejectedValue(new Error("Gmail SMTP send failed (code ECONNECTION)"));
    const { o, customer } = await seed({ status: "pending" });
    const r = await cancelOrder(asDb(db), { id: customer.id, role: "customer", status: "active" }, o.id);
    restore();
    expect(r).toMatchObject({ status: "cancelled", changed: true });
    expect((await getOrder(db, o.id)).status).toBe("cancelled");
  });

  it("no email when emails are disabled", async () => {
    h.enabled = false;
    const { o, actor } = await seed({ status: "pending" });
    await updateOrderStatus(asDb(db), actor, o.id, "cancelled");
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("shipped hook", () => {
  const SHIP = { shipment: { courier: "jnt_express", trackingNumber: "JT1234567890" } } as const;

  it("one shipped email with courier and tracking, after commit; repeat sends nothing", async () => {
    const { o, actor } = await seed({ status: "processing" });
    observe = async () => (await getOrder(db, o.id)).trackingNumber;
    await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, SHIP);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].text).toContain("JT1234567890");
    expect(observed).toEqual(["JT1234567890"]);
    const again = await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, SHIP);
    expect(again.changed).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("no email for processing or delivered transitions", async () => {
    const { o, actor } = await seed({ status: "pending" });
    await updateOrderStatus(asDb(db), actor, o.id, "processing");
    expect(sent()).toHaveLength(0);
    await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, SHIP);
    expect(sent()).toHaveLength(1);
    await updateOrderStatus(asDb(db), actor, o.id, "delivered");
    expect(sent()).toHaveLength(1);
  });

  it("a rejected ship (missing shipment) sends nothing and a throwing sender keeps the result", async () => {
    const { o, actor } = await seed({ status: "processing" });
    await expect(updateOrderStatus(asDb(db), actor, o.id, "shipped")).rejects.toBeTruthy();
    expect(sent()).toHaveLength(0);
    const restore = quiet();
    h.send.mockRejectedValue(new Error("boom"));
    const r = await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, SHIP);
    restore();
    expect(r).toMatchObject({ status: "shipped", changed: true });
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });
});

describe("admin payment hook (updatePaymentStatus)", () => {
  it("paid sends one invoice after commit; paid again sends nothing", async () => {
    const { o, actor } = await seed({ status: "pending" });
    observe = async () => (await getOrder(db, o.id)).paymentStatus;
    await updatePaymentStatus(asDb(db), actor, o.id, "paid");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].subject).toMatch(/invoice/i);
    expect(observed).toEqual(["paid"]);
    const again = await updatePaymentStatus(asDb(db), actor, o.id, "paid");
    expect(again.changed).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("non-paid payment changes send nothing", async () => {
    const { o, actor } = await seed({ status: "pending" });
    await updatePaymentStatus(asDb(db), actor, o.id, "failed");
    await updatePaymentStatus(asDb(db), actor, o.id, "unpaid");
    expect(sent()).toHaveLength(0);
  });

  it("a throwing sender keeps the paid result", async () => {
    const restore = quiet();
    h.send.mockRejectedValue(new Error("boom"));
    const { o, actor } = await seed({ status: "pending" });
    const r = await updatePaymentStatus(asDb(db), actor, o.id, "paid");
    restore();
    expect(r).toMatchObject({ paymentStatus: "paid", changed: true });
    expect((await getOrder(db, o.id)).paymentStatus).toBe("paid");
  });
});

describe("markOrderPaidByMaya hook", () => {
  it("sends one invoice; a duplicate webhook sends nothing", async () => {
    const o = await mayaOrder();
    observe = async () => (await getOrder(db, o.orderId)).paymentStatus;
    expect(await markOrderPaidByMaya(asDb(db), ev(o.orderId))).toBe("paid");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].html).toContain("Widget");
    expect(observed).toEqual(["paid"]);
    expect(await markOrderPaidByMaya(asDb(db), ev(o.orderId))).toBe("already_paid");
    expect(sent()).toHaveLength(1);
  });

  it("no email on amount mismatch or an unknown order", async () => {
    const restore = quiet();
    const o = await mayaOrder();
    expect(await markOrderPaidByMaya(asDb(db), { ...ev(o.orderId), amountCents: 1 })).toBe("amount_mismatch");
    expect(await markOrderPaidByMaya(asDb(db), ev(randomUUID()))).toBe("ignored");
    restore();
    expect(sent()).toHaveLength(0);
  });

  it("a throwing sender keeps the 'paid' result and the paid row", async () => {
    h.send.mockRejectedValue(new Error("boom"));
    const restore = quiet();
    const o = await mayaOrder();
    expect(await markOrderPaidByMaya(asDb(db), ev(o.orderId))).toBe("paid");
    restore();
    expect((await getOrder(db, o.orderId)).paymentStatus).toBe("paid");
  });
});

describe("reconcileMayaPayment hook (legacy orders)", () => {
  const provider = (state: PaymentState) =>
    ({
      name: "maya" as const,
      createCheckoutSession: vi.fn(),
      getPaymentState: vi.fn(async () => state),
      getPaymentReference: vi.fn(async (): Promise<string | null> => null),
      getCheckout: vi.fn(async (): Promise<CheckoutDetails | null> => null),
    }) satisfies PaymentProvider & Record<string, unknown>;

  it("paid: one invoice, second reconcile sends nothing", async () => {
    const o = await mayaOrder();
    const p = provider({ status: "paid", amountCents: 10000, currency: "PHP" });
    await reconcileMayaPayment(asDb(db), o.orderId, p);
    await reconcileMayaPayment(asDb(db), o.orderId, p);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].subject).toMatch(/invoice/i);
  });

  it("expired: one cancelled email (no refund line, unpaid); repeat sends nothing", async () => {
    const o = await mayaOrder();
    const p = provider({ status: "expired" });
    await reconcileMayaPayment(asDb(db), o.orderId, p);
    await reconcileMayaPayment(asDb(db), o.orderId, p);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].subject).toMatch(/cancel/i);
    expect(sent()[0].text).not.toMatch(/refund/i);
  });

  it("open sends nothing", async () => {
    const o = await mayaOrder();
    await reconcileMayaPayment(asDb(db), o.orderId, provider({ status: "open" }));
    expect(sent()).toHaveLength(0);
  });
});

describe("finalizeMayaCheckout hook", () => {
  const SHIP = { name: "Juan Dela Cruz", phone: "0917 123 4567", address: "123 Rizal Street, Manila" };

  async function paidCheckout(stock = 10) {
    const user = await insertUser(db);
    const product = await insertProduct(db, { name: "Gadget", amount: "50.00", stock });
    const payload: CheckoutPayload = {
      ref: randomUUID(),
      uid: user.id,
      key: randomUUID(),
      email: "juan@example.com",
      ship: SHIP,
      pm: "maya",
      items: [{ id: product.id, qty: 2, cents: 5000 }],
      fee: 500,
      total: 10500,
      iat: 1_700_000_000_000,
    };
    const provider = {
      name: "maya" as const,
      createCheckoutSession: vi.fn(),
      getPaymentState: vi.fn(async (): Promise<PaymentState> => ({ status: "paid", amountCents: 10500, currency: "PHP", paidCount: 1, paymentId: "co_1" })),
      getCheckout: vi.fn(async (): Promise<CheckoutDetails | null> => ({
        checkoutId: "co_1",
        referenceNumber: payload.ref,
        metadata: signCheckoutPayload(payload),
        createdAt: null,
      })),
      getPaymentReference: vi.fn(async (): Promise<string | null> => null),
    } satisfies PaymentProvider & Record<string, unknown>;
    return { user, product, payload, provider };
  }

  it("paid: one invoice to the checkout email after commit; replay sends nothing", async () => {
    const c = await paidCheckout();
    observe = async () => (await getOrder(db, c.payload.ref))?.paymentStatus;
    const r = await finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider);
    expect(r).toMatchObject({ outcome: "paid", changed: true });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].to).toBe("juan@example.com");
    expect(sent()[0].subject).toMatch(/invoice/i);
    expect(sent()[0].html).toContain("Gadget");
    expect(observed).toEqual(["paid"]);
    const replay = await finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider);
    expect(replay.changed).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it("two simultaneous finalizers send exactly one email", async () => {
    const c = await paidCheckout();
    await Promise.all([
      finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider),
      finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider),
    ]);
    expect(sent()).toHaveLength(1);
  });

  it("sold out: one cancelled email with a refund line; replay sends nothing", async () => {
    const c = await paidCheckout();
    await db.update(products).set({ stock: 1 }).where(eq(products.id, c.product.id));
    const restore = quiet();
    const r = await finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider);
    await finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider);
    restore();
    expect(r.outcome).toBe("sold_out");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].subject).toMatch(/cancel/i);
    expect(sent()[0].text).toMatch(/refund/i);
    expect(sent()[0].text).toMatch(/sold out/i);
  });

  it("not paid / bad signature / amount mismatch send nothing", async () => {
    const restore = quiet();
    const open = await paidCheckout();
    open.provider.getPaymentState.mockResolvedValue({ status: "open" } as PaymentState);
    await finalizeMayaCheckout(asDb(db), open.payload.ref, open.provider);
    const bad = await paidCheckout();
    bad.provider.getPaymentState.mockResolvedValue({ status: "paid", amountCents: 1, currency: "PHP" } as PaymentState);
    await finalizeMayaCheckout(asDb(db), bad.payload.ref, bad.provider);
    restore();
    expect(sent()).toHaveLength(0);
  });

  it("a throwing sender does not change the finalize result", async () => {
    const restore = quiet();
    h.send.mockRejectedValue(new Error("boom"));
    const c = await paidCheckout();
    const r = await finalizeMayaCheckout(asDb(db), c.payload.ref, c.provider);
    restore();
    expect(r).toMatchObject({ outcome: "paid", changed: true });
    expect(await getOrder(db, c.payload.ref)).toMatchObject({ paymentStatus: "paid" });
  });

  it("finalize of an existing legacy order delegates to reconcile and still sends once", async () => {
    const o = await mayaOrder();
    await db.update(orders).set({ mayaCheckoutId: "co_legacy" }).where(eq(orders.id, o.orderId));
    const p = {
      name: "maya" as const,
      createCheckoutSession: vi.fn(),
      getPaymentState: vi.fn(async (): Promise<PaymentState> => ({ status: "paid", amountCents: 10000, currency: "PHP" })),
      getCheckout: vi.fn(async (): Promise<CheckoutDetails | null> => null),
      getPaymentReference: vi.fn(async (): Promise<string | null> => null),
    } satisfies PaymentProvider & Record<string, unknown>;
    await finalizeMayaCheckout(asDb(db), o.orderId, p);
    await finalizeMayaCheckout(asDb(db), o.orderId, p);
    expect(sent()).toHaveLength(1);
  });
});
