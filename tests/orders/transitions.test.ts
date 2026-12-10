import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders } from "@/lib/db/schema";
import { updateOrderStatus, updatePaymentStatus } from "@/features/orders/services/order-service";
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentStatus,
} from "@/lib/domain/constants";
import { canTransitionPayment } from "@/features/orders/payment-transitions";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, rejection } from "../helpers/orders";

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
});

// docs/decisions.md "Allowed order status transitions" (written out independently of the code).
const ORDER_ALLOWED: Record<OrderStatus, OrderStatus[]> = {
  pending: ["processing", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};
// docs/decisions.md "Allowed payment status transitions (admin, manual)".
const PAYMENT_ALLOWED: Record<PaymentStatus, PaymentStatus[]> = {
  unpaid: ["paid", "failed"],
  failed: ["paid", "unpaid"],
  paid: ["refunded", "partially_refunded"],
  partially_refunded: ["refunded"],
  refunded: [],
};

// Shipping needs a courier and tracking number (D16); every shipped step passes one.
const SHIPMENT = { courier: "jnt_express", trackingNumber: "JT1234567890" } as const;
const optionsFor = (to: OrderStatus) => (to === "shipped" ? { shipment: SHIPMENT } : {});

async function seed() {
  const admin = await insertUser(db, { role: "admin" });
  const customer = await insertUser(db);
  return { admin, customer, adminActor: { id: admin.id, role: "admin" as const, status: "active" } };
}

const pairs = ORDER_STATUSES.flatMap((from) => ORDER_STATUSES.map((to) => [from, to] as const));

describe("updateOrderStatus transition table (ORD-10, decisions.md)", () => {
  it.each(pairs)("%s -> %s", async (from, to) => {
    const { adminActor } = await seed();
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id, { status: from });
    const call = updateOrderStatus(asDb(db), adminActor, o.id, to, "note", optionsFor(to));

    if (from === to) {
      // decisions.md: requesting the current status again is an idempotent no-op, no history row.
      expect(await call).toEqual({ orderId: o.id, status: from, changed: false, stockRestored: false });
      expect((await getOrder(db, o.id)).status).toBe(from);
      expect(await historyOf(db, o.id)).toHaveLength(0);
    } else if (ORDER_ALLOWED[from].includes(to)) {
      const r = await call;
      expect(r).toMatchObject({ orderId: o.id, status: to, changed: true });
      expect((await getOrder(db, o.id)).status).toBe(to);
      const h = await historyOf(db, o.id);
      expect(h.filter((x) => x.status === to)).toHaveLength(1);
      expect(h[0].changedBy).toBe(adminActor.id);
    } else {
      const e = await rejection(call);
      expect(e).toBeInstanceOf(ConflictError);
      expect((await getOrder(db, o.id)).status).toBe(from);
      expect(await historyOf(db, o.id)).toHaveLength(0);
    }
  });

  it("records the optional note in history", async () => {
    const { adminActor } = await seed();
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id);
    await updateOrderStatus(asDb(db), adminActor, o.id, "processing", "  packed  ");
    expect((await historyOf(db, o.id))[0].note).toBe("packed");
  });

  it("walks the happy path pending -> processing -> shipped -> delivered with a history row each", async () => {
    const { adminActor } = await seed();
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id);
    for (const s of ["processing", "shipped", "delivered"] as const) {
      await updateOrderStatus(asDb(db), adminActor, o.id, s, undefined, optionsFor(s));
    }
    expect((await historyOf(db, o.id)).map((h) => h.status).sort()).toEqual(
      ["delivered", "processing", "shipped"],
    );
  });

  it("unknown order is NotFound", async () => {
    const { adminActor } = await seed();
    const e = await rejection(
      updateOrderStatus(asDb(db), adminActor, "33333333-3333-4333-8333-333333333333", "processing"),
    );
    expect(e).toBeInstanceOf(NotFoundError);
  });

  it("a non-admin (customer, even the owner) is rejected and nothing changes (AUTH-05)", async () => {
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id);
    const e = await rejection(
      updateOrderStatus(asDb(db), { id: c.id, role: "customer", status: "active" }, o.id, "processing"),
    );
    expect(e).toBeInstanceOf(ForbiddenError);
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });

  it("a deactivated admin and the system actor are rejected", async () => {
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id);
    const inactive = await insertUser(db, { role: "admin", status: "inactive" });
    expect(
      await rejection(
        updateOrderStatus(asDb(db), { id: inactive.id, role: "admin", status: "inactive" }, o.id, "processing"),
      ),
    ).toBeInstanceOf(ForbiddenError);
    expect(
      await rejection(updateOrderStatus(asDb(db), { id: null, role: "system" }, o.id, "processing")),
    ).toBeInstanceOf(ForbiddenError);
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });
});

const payPairs = PAYMENT_STATUSES.flatMap((from) => PAYMENT_STATUSES.map((to) => [from, to] as const));

describe("updatePaymentStatus transition table (ORD-11, decisions.md)", () => {
  it("canTransitionPayment matches the documented table", () => {
    for (const [from, to] of payPairs) {
      expect(canTransitionPayment(from, to), `${from}->${to}`).toBe(PAYMENT_ALLOWED[from].includes(to));
    }
  });

  it.each(payPairs)("%s -> %s", async (from, to) => {
    const { adminActor } = await seed();
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id, { paymentStatus: from, status: "processing" });
    const call = updatePaymentStatus(asDb(db), adminActor, o.id, to);

    if (from === to) {
      expect(await call).toMatchObject({ changed: false, paymentStatus: to });
      expect(await historyOf(db, o.id)).toHaveLength(0);
    } else if (PAYMENT_ALLOWED[from].includes(to)) {
      expect(await call).toMatchObject({ changed: true, paymentStatus: to });
      const row = await getOrder(db, o.id);
      expect(row.paymentStatus).toBe(to);
      expect(row.status).toBe("processing"); // order status independent of payment status
      const h = await historyOf(db, o.id);
      expect(h).toHaveLength(1);
      expect(h[0].note).toContain(`${from} -> ${to}`);
      expect(h[0].status).toBe("processing");
    } else {
      expect(await rejection(call)).toBeInstanceOf(ConflictError);
      expect((await getOrder(db, o.id)).paymentStatus).toBe(from);
      expect(await historyOf(db, o.id)).toHaveLength(0);
    }
  });

  it("a non-admin cannot change payment status", async () => {
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id);
    const e = await rejection(
      updatePaymentStatus(asDb(db), { id: c.id, role: "customer", status: "active" }, o.id, "paid"),
    );
    expect(e).toBeInstanceOf(ForbiddenError);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("unpaid");
  });

  it("unknown order is NotFound", async () => {
    const { adminActor } = await seed();
    const e = await rejection(
      updatePaymentStatus(asDb(db), adminActor, "33333333-3333-4333-8333-333333333333", "paid"),
    );
    expect(e).toBeInstanceOf(NotFoundError);
  });

  it("paying a pending order moves it to processing (D16) and does not touch stock", async () => {
    const { adminActor } = await seed();
    const c = await insertUser(db);
    const p = await insertProduct(db, { stock: 7 });
    const o = await insertOrder(db, c.id);
    await updatePaymentStatus(asDb(db), adminActor, o.id, "paid");
    expect((await getOrder(db, o.id)).status).toBe("processing");
    const [row] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(row.stockRestoredAt).toBeNull();
    expect(p.stock).toBe(7);
  });
});
