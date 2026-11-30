// PGlite is single-connection: "concurrent" cancels are serialized by the
// driver, so they prove the stock_restored_at guard, not real row-lock races.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orderItems, orders, users } from "@/lib/db/schema";
import { cancelOrder, createOrder, updateOrderStatus } from "@/features/orders/services/order-service";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, orderInput, rejection, stockOf } from "../helpers/orders";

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

type U = Awaited<ReturnType<typeof insertUser>>;

async function setup(qty = 3, stock = 10) {
  const customer = await insertUser(db);
  const admin = await insertUser(db, { role: "admin" });
  const product = await insertProduct(db, { stock, amount: "10.00" });
  const placed = await createOrder(
    asDb(db),
    customer,
    orderInput([{ productId: product.id, quantity: qty }]),
    { shippingFeeCents: 0 },
  );
  return { customer, admin, product, orderId: placed.orderId, afterPlace: stock - qty };
}

const setStatus = (id: string, status: string, extra: Partial<typeof orders.$inferInsert> = {}) =>
  db.update(orders).set({ status, ...extra }).where(eq(orders.id, id));

const asActor = (u: U) => ({ id: u.id, role: u.role as "admin" | "customer", status: u.status });
const cancel = (u: U, orderId: string, reason?: string) =>
  cancelOrder(asDb(db), asActor(u), orderId, { reason });

describe("cancelOrder by customer (ORD-09, INV-06, INV-07)", () => {
  it("restores stock once, marks cancelled, writes history", async () => {
    const s = await setup(3, 10);
    expect(await stockOf(db, s.product.id)).toBe(7);
    const r = await cancel(s.customer, s.orderId);
    expect(r).toEqual({ orderId: s.orderId, status: "cancelled", changed: true, stockRestored: true });
    expect(await stockOf(db, s.product.id)).toBe(10);
    const o = await getOrder(db, s.orderId);
    expect(o.status).toBe("cancelled");
    expect(o.stockRestoredAt).not.toBeNull();
    const h = await historyOf(db, s.orderId);
    expect(h.map((x) => x.status).sort()).toEqual(["cancelled", "pending"]);
    expect(h.find((x) => x.status === "cancelled")).toMatchObject({
      changedBy: s.customer.id,
      note: "Cancelled by the customer.",
    });
  });

  it("repeated cancels restore stock only once (INV-07)", async () => {
    const s = await setup(3, 10);
    await cancel(s.customer, s.orderId);
    const again = await cancel(s.customer, s.orderId);
    expect(again).toMatchObject({ changed: false, stockRestored: false });
    expect(await stockOf(db, s.product.id)).toBe(10);
    // idempotent no-op must not add another history row
    expect((await historyOf(db, s.orderId)).filter((h) => h.status === "cancelled")).toHaveLength(1);
  });

  it("parallel cancels (customer + admin + customer) restore stock exactly once", async () => {
    const s = await setup(4, 10);
    const rs = await Promise.all([
      cancel(s.customer, s.orderId),
      cancel(s.customer, s.orderId),
      cancelOrder(asDb(db), asActor(s.admin), s.orderId),
    ]);
    expect(rs.filter((r) => r.stockRestored)).toHaveLength(1);
    expect(rs.filter((r) => r.changed)).toHaveLength(1);
    expect(await stockOf(db, s.product.id)).toBe(10);
  });

  it("cancelling then restoring does not push stock above original with multi-line orders", async () => {
    const customer = await insertUser(db);
    const a = await insertProduct(db, { stock: 5 });
    const b = await insertProduct(db, { stock: 8 });
    const placed = await createOrder(
      asDb(db),
      customer,
      orderInput([
        { productId: a.id, quantity: 2 },
        { productId: b.id, quantity: 5 },
      ]),
      { shippingFeeCents: 0 },
    );
    await cancel(customer, placed.orderId);
    await cancel(customer, placed.orderId);
    expect(await stockOf(db, a.id)).toBe(5);
    expect(await stockOf(db, b.id)).toBe(8);
  });

  it.each(["processing", "shipped", "delivered"])("customer cannot cancel a %s order", async (status) => {
    const s = await setup(2, 10);
    await setStatus(s.orderId, status);
    const e = await rejection(cancel(s.customer, s.orderId));
    expect(e).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, s.orderId)).status).toBe(status);
    expect(await stockOf(db, s.product.id)).toBe(8);
  });

  it("another customer gets NotFound and nothing changes (AUTH-04)", async () => {
    const s = await setup(2, 10);
    const other = await insertUser(db);
    const e = await rejection(cancel(other, s.orderId));
    expect(e).toBeInstanceOf(NotFoundError);
    expect((await getOrder(db, s.orderId)).status).toBe("pending");
    expect(await stockOf(db, s.product.id)).toBe(8);
  });

  it("unknown order id is NotFound", async () => {
    const c = await insertUser(db);
    const e = await rejection(cancel(c, "22222222-2222-4222-8222-222222222222"));
    expect(e).toBeInstanceOf(NotFoundError);
  });

  it("a deactivated customer cannot cancel", async () => {
    const s = await setup(2, 10);
    await db.update(users).set({ status: "inactive" }).where(eq(users.id, s.customer.id));
    const e = await rejection(
      cancelOrder(asDb(db), { id: s.customer.id, role: "customer", status: "inactive" }, s.orderId),
    );
    expect(e).toBeInstanceOf(ForbiddenError);
    expect((await getOrder(db, s.orderId)).status).toBe("pending");
  });
});

describe("cancelOrder by admin (ORD-10)", () => {
  it("admin cancels a processing order and stock is restored", async () => {
    const s = await setup(3, 10);
    await setStatus(s.orderId, "processing");
    const r = await cancel(s.admin, s.orderId, "Out of courier coverage");
    expect(r).toMatchObject({ changed: true, stockRestored: true });
    expect(await stockOf(db, s.product.id)).toBe(10);
    const h = (await historyOf(db, s.orderId)).find((x) => x.status === "cancelled");
    expect(h?.note).toContain("Out of courier coverage");
    expect(h?.changedBy).toBe(s.admin.id);
  });

  it("admin cancelling another customer's order works", async () => {
    const s = await setup(1, 4);
    const r = await cancel(s.admin, s.orderId);
    expect(r.changed).toBe(true);
    expect(await stockOf(db, s.product.id)).toBe(4);
  });

  it.each(["shipped", "delivered"])("a %s order cannot be cancelled, even by admin", async (status) => {
    const s = await setup(2, 10);
    await setStatus(s.orderId, status);
    const e = await rejection(cancel(s.admin, s.orderId));
    expect(e).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, s.orderId)).status).toBe(status);
    expect(await stockOf(db, s.product.id)).toBe(8);
  });

  it("updateOrderStatus(cancelled) restores stock once and is idempotent", async () => {
    const s = await setup(3, 10);
    const a = await updateOrderStatus(asDb(db), asActor(s.admin), s.orderId, "cancelled");
    const b = await updateOrderStatus(asDb(db), asActor(s.admin), s.orderId, "cancelled");
    expect(a).toMatchObject({ changed: true, stockRestored: true });
    expect(b).toMatchObject({ changed: false, stockRestored: false });
    expect(await stockOf(db, s.product.id)).toBe(10);
  });
});

describe("cancelOrder with stock never deducted (INV-06)", () => {
  async function undeducted(userId: string) {
    const p = await insertProduct(db, { stock: 5 });
    const o = await insertOrder(db, userId, { stockDeducted: false });
    await db.insert(orderItems).values({
      orderId: o.id,
      productId: p.id,
      productName: "Widget",
      unitPrice: "10.00",
      quantity: 4,
      lineTotal: "40.00",
    });
    return { p, o };
  }

  it("never restores stock when stock_deducted = false", async () => {
    const c = await insertUser(db);
    const { p, o } = await undeducted(c.id);
    const r = await cancel(c, o.id);
    expect(r).toMatchObject({ changed: true, stockRestored: false });
    expect(await stockOf(db, p.id)).toBe(5);
    const row = await getOrder(db, o.id);
    expect(row.status).toBe("cancelled");
    expect(row.stockRestoredAt).toBeNull();
  });

  it("an order whose stock was already restored is not restored again", async () => {
    const c = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const o = await insertOrder(db, c.id, { stockDeducted: true, stockRestoredAt: new Date() });
    await db.insert(orderItems).values({
      orderId: o.id,
      productId: p.id,
      productName: "Widget",
      unitPrice: "10.00",
      quantity: 4,
      lineTotal: "40.00",
    });
    const r = await cancel(c, o.id);
    expect(r.stockRestored).toBe(false);
    expect(await stockOf(db, p.id)).toBe(5);
  });
});

describe("cancelOrder of a paid order (D6, ORD-10)", () => {
  it("adds a refund note, restores stock, and leaves payment status untouched", async () => {
    const s = await setup(2, 10);
    await db.update(orders).set({ paymentStatus: "paid" }).where(eq(orders.id, s.orderId));
    const r = await cancel(s.customer, s.orderId);
    expect(r.stockRestored).toBe(true);
    const o = await getOrder(db, s.orderId);
    expect(o.paymentStatus).toBe("paid");
    const note = (await historyOf(db, s.orderId)).find((x) => x.status === "cancelled")?.note;
    expect(note).toMatch(/refund/i);
  });

  it("partially_refunded also gets the refund note", async () => {
    const s = await setup(2, 10);
    await db.update(orders).set({ paymentStatus: "partially_refunded" }).where(eq(orders.id, s.orderId));
    await cancel(s.customer, s.orderId);
    const note = (await historyOf(db, s.orderId)).find((x) => x.status === "cancelled")?.note;
    expect(note).toMatch(/refund/i);
    expect((await getOrder(db, s.orderId)).paymentStatus).toBe("partially_refunded");
  });

  it("an unpaid cancel has no refund note", async () => {
    const s = await setup(2, 10);
    await cancel(s.customer, s.orderId);
    const note = (await historyOf(db, s.orderId)).find((x) => x.status === "cancelled")?.note;
    expect(note).not.toMatch(/refund/i);
  });
});
