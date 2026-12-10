// Customer / guest receipt confirmation (D17, ORD-status, AUTH-04) and the DTO flags.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orderStatusHistory, orders } from "@/lib/db/schema";
import { confirmGuestOrderReceived, confirmOrderReceived } from "@/features/orders/services/order-service";
import { getOrderDetail, lookupGuestOrder, trackOrderByNumber } from "@/features/orders/services/order-queries";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { insertOrder, insertUser, truncateAll, type TestDb } from "../helpers/db";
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

const NEVER = "00000000-0000-4000-8000-000000000000";

async function shippedOrder(over: Partial<typeof orders.$inferInsert> = {}) {
  const customer = await insertUser(db);
  const o = await insertOrder(db, customer.id, {
    status: "shipped",
    shippedAt: new Date("2026-12-01T00:00:00Z"),
    ...over,
  });
  return { customer, o };
}

describe("confirmOrderReceived (D17)", () => {
  it("owner: shipped -> delivered with one history row by the customer", async () => {
    const { customer, o } = await shippedOrder({ paymentStatus: "paid" });
    const r = await confirmOrderReceived(asDb(db), { id: customer.id, status: "active" }, o.id);
    expect(r).toEqual({ orderId: o.id, status: "delivered", changed: true });
    const after = await getOrder(db, o.id);
    expect(after.status).toBe("delivered");
    expect(after.paymentStatus).toBe("paid");
    const h = await historyOf(db, o.id);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ status: "delivered", changedBy: customer.id });
  });

  it("payment_status stays unpaid on an unpaid COD order", async () => {
    const { customer, o } = await shippedOrder({ paymentMethod: "cod", paymentStatus: "unpaid" });
    await confirmOrderReceived(asDb(db), { id: customer.id }, o.id);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("unpaid");
  });

  it("already delivered is an idempotent no-op with no extra history", async () => {
    const { customer, o } = await shippedOrder();
    await confirmOrderReceived(asDb(db), { id: customer.id }, o.id);
    const again = await confirmOrderReceived(asDb(db), { id: customer.id }, o.id);
    expect(again).toEqual({ orderId: o.id, status: "delivered", changed: false });
    expect(await historyOf(db, o.id)).toHaveLength(1);
  });

  it.each(["pending", "processing", "cancelled"])("%s -> ConflictError, unchanged", async (status) => {
    const { customer, o } = await shippedOrder({ status });
    const e = await rejection(confirmOrderReceived(asDb(db), { id: customer.id }, o.id));
    expect(e).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, o.id)).status).toBe(status);
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("non-owner gets NotFoundError and the order is untouched", async () => {
    const { o } = await shippedOrder();
    const other = await insertUser(db);
    const e = await rejection(confirmOrderReceived(asDb(db), { id: other.id }, o.id));
    expect(e).toBeInstanceOf(NotFoundError);
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });

  it("an admin who does not own the order cannot confirm it", async () => {
    const { o } = await shippedOrder();
    const admin = await insertUser(db, { role: "admin" });
    const e = await rejection(confirmOrderReceived(asDb(db), { id: admin.id, status: "active" }, o.id));
    expect(e).toBeInstanceOf(NotFoundError);
  });

  it("missing order -> NotFoundError", async () => {
    const u = await insertUser(db);
    const e = await rejection(confirmOrderReceived(asDb(db), { id: u.id }, NEVER));
    expect(e).toBeInstanceOf(NotFoundError);
  });

  it("deactivated account is refused (ForbiddenError) and nothing changes", async () => {
    const { customer, o } = await shippedOrder();
    const e = await rejection(confirmOrderReceived(asDb(db), { id: customer.id, status: "deactivated" }, o.id));
    expect(e).toBeInstanceOf(ForbiddenError);
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });
});

describe("confirmGuestOrderReceived (D17)", () => {
  it("matching number + email delivers; history changedBy is the order's user", async () => {
    const { customer, o } = await shippedOrder({ contactEmail: "guest@example.com" });
    const r = await confirmGuestOrderReceived(asDb(db), { orderNumber: o.orderNumber, email: "guest@example.com" });
    expect(r).toMatchObject({ status: "delivered", changed: true });
    expect((await getOrder(db, o.id)).status).toBe("delivered");
    expect((await historyOf(db, o.id))[0].changedBy).toBe(customer.id);
  });

  it("email case/whitespace and order number case match like lookup", async () => {
    const { o } = await shippedOrder({ contactEmail: "guest@example.com" });
    const input = { orderNumber: `  ${o.orderNumber.toLowerCase()} `, email: "  GUEST@Example.COM " };
    await expect(lookupGuestOrder(asDb(db), input)).resolves.toMatchObject({ orderNumber: o.orderNumber });
    const r = await confirmGuestOrderReceived(asDb(db), input);
    expect(r.changed).toBe(true);
  });

  it("wrong email, unknown number and invalid input give the same generic NotFoundError", async () => {
    const { o } = await shippedOrder({ contactEmail: "guest@example.com" });
    const msgs = new Set<string>();
    for (const input of [
      { orderNumber: o.orderNumber, email: "other@example.com" },
      { orderNumber: "NOPE-0000", email: "guest@example.com" },
      { orderNumber: o.orderNumber, email: "not-an-email" },
    ]) {
      const e = await rejection(confirmGuestOrderReceived(asDb(db), input));
      expect(e).toBeInstanceOf(NotFoundError);
      msgs.add(e.message);
    }
    expect(msgs.size).toBe(1);
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });

  it("non-shipped order -> ConflictError; delivered -> changed:false", async () => {
    const { o } = await shippedOrder({ status: "processing", contactEmail: "g@example.com" });
    const input = { orderNumber: o.orderNumber, email: "g@example.com" };
    expect(await rejection(confirmGuestOrderReceived(asDb(db), input))).toBeInstanceOf(ConflictError);
    await db.update(orders).set({ status: "delivered" }).where(eq(orders.id, o.id));
    expect((await confirmGuestOrderReceived(asDb(db), input)).changed).toBe(false);
    expect(await db.select().from(orderStatusHistory)).toHaveLength(0);
  });
});

describe("OrderDetailDto confirm flags (D17)", () => {
  it("customerCanConfirmReceipt true only for owner + shipped; autoDeliverAt = ship time + 7d", async () => {
    const { customer, o } = await shippedOrder();
    const d = await getOrderDetail(asDb(db), { id: customer.id, role: "customer" }, o.id);
    expect(d.customerCanConfirmReceipt).toBe(true);
    expect(d.autoDeliverAt).toBe("2026-12-08T00:00:00.000Z");
  });

  it("false for an admin viewer who is not the owner", async () => {
    const { o } = await shippedOrder();
    const admin = await insertUser(db, { role: "admin" });
    const d = await getOrderDetail(asDb(db), { id: admin.id, role: "admin" }, o.id);
    expect(d.customerCanConfirmReceipt).toBe(false);
  });

  it.each(["pending", "processing", "delivered", "cancelled"])("false (and no autoDeliverAt) for %s", async (status) => {
    const { customer, o } = await shippedOrder({ status });
    const d = await getOrderDetail(asDb(db), { id: customer.id, role: "customer" }, o.id);
    expect(d.customerCanConfirmReceipt).toBe(false);
    expect(d.autoDeliverAt).toBeNull();
  });

  it("legacy shipped order with no shipped_at uses the latest shipped history row", async () => {
    const { customer, o } = await shippedOrder({ shippedAt: null });
    await db.insert(orderStatusHistory).values([
      { orderId: o.id, status: "shipped", createdAt: new Date("2026-11-01T00:00:00Z") },
      { orderId: o.id, status: "shipped", createdAt: new Date("2026-12-02T00:00:00Z") },
    ]);
    const d = await getOrderDetail(asDb(db), { id: customer.id, role: "customer" }, o.id);
    expect(d.autoDeliverAt).toBe("2026-12-09T00:00:00.000Z");
  });

  it("guest lookup of a shipped order can confirm; public tracking exposes no confirm flag", async () => {
    const { o } = await shippedOrder({ contactEmail: "g@example.com" });
    const l = await lookupGuestOrder(asDb(db), { orderNumber: o.orderNumber, email: "g@example.com" });
    expect(l.customerCanConfirmReceipt).toBe(true);
    const t = await trackOrderByNumber(asDb(db), { orderNumber: o.orderNumber });
    expect(t).not.toHaveProperty("customerCanConfirmReceipt");
    expect(t).not.toHaveProperty("autoDeliverAt");
    expect(JSON.stringify(t)).not.toMatch(/ConfirmReceipt|autoDeliver/);
  });
});
