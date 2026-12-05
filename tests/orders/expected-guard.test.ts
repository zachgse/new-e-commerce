// Optional `expected` stale-state guard on the order services (D14, AI-11).
// Absent = the old behaviour; mismatched = ConflictError and no write at all.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { cancelOrder, updateOrderStatus, updatePaymentStatus } from "@/features/orders/services/order-service";
import { ConflictError } from "@/lib/errors";
import { insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, rejection, stockOf } from "../helpers/orders";
import { bareOrder, mkAdmin, placeOrder } from "../helpers/assistant";

let db: TestDb;
let close: () => Promise<void>;
let adminId: string;
const actor = () => ({ id: adminId, role: "admin" as const, status: "active" });

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  adminId = (await mkAdmin(db)).id;
});

describe("updateOrderStatus expected (AI-11)", () => {
  it("absent: old behaviour", async () => {
    const o = await bareOrder(db);
    expect(await updateOrderStatus(asDb(db), actor(), o.id, "processing")).toMatchObject({ status: "processing", changed: true });
    expect(await updateOrderStatus(asDb(db), actor(), o.id, "processing", undefined, {})).toMatchObject({ changed: false });
  });

  it("matching expected applies", async () => {
    const o = await bareOrder(db);
    const r = await updateOrderStatus(asDb(db), actor(), o.id, "processing", undefined, {
      expected: { status: "pending", paymentStatus: "unpaid" },
    });
    expect(r.changed).toBe(true);
  });

  it("mismatched status: ConflictError, no status change, no history row", async () => {
    const o = await bareOrder(db, { status: "processing" });
    const err = await rejection(
      updateOrderStatus(asDb(db), actor(), o.id, "shipped", undefined, { expected: { status: "pending" } }),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/changed since proposed/i);
    expect((await getOrder(db, o.id)).status).toBe("processing");
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("mismatched payment status alone also conflicts", async () => {
    const o = await bareOrder(db, { paymentStatus: "paid" });
    const err = await rejection(
      updateOrderStatus(asDb(db), actor(), o.id, "processing", undefined, {
        expected: { status: "pending", paymentStatus: "unpaid" },
      }),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });

  it("an already-at-target order with a mismatched expected is a conflict, not a silent no-op", async () => {
    const o = await bareOrder(db, { status: "processing" });
    expect(
      await rejection(updateOrderStatus(asDb(db), actor(), o.id, "processing", undefined, { expected: { status: "pending" } })),
    ).toBeInstanceOf(ConflictError);
  });

  it("cancelling through updateOrderStatus honours expected and restores no stock on conflict", async () => {
    const p = await insertProduct(db, { stock: 5 });
    const placed = await placeOrder(db, [{ productId: p.id, quantity: 2 }]);
    const err = await rejection(
      updateOrderStatus(asDb(db), actor(), placed.orderId, "cancelled", undefined, { expected: { status: "processing" } }),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, placed.orderId)).status).toBe("pending");
    expect(await stockOf(db, p.id)).toBe(3);
  });
});

describe("cancelOrder expected (AI-11, INV-06/07)", () => {
  it("absent: old behaviour (cancels, restores once)", async () => {
    const p = await insertProduct(db, { stock: 5 });
    const placed = await placeOrder(db, [{ productId: p.id, quantity: 2 }]);
    expect(await cancelOrder(asDb(db), actor(), placed.orderId)).toMatchObject({ changed: true, stockRestored: true });
    expect(await cancelOrder(asDb(db), actor(), placed.orderId)).toMatchObject({ changed: false, stockRestored: false });
    expect(await stockOf(db, p.id)).toBe(5);
  });

  it("matching expected cancels and restores", async () => {
    const p = await insertProduct(db, { stock: 5 });
    const placed = await placeOrder(db, [{ productId: p.id, quantity: 2 }]);
    const r = await cancelOrder(asDb(db), actor(), placed.orderId, {
      expected: { status: "pending", paymentStatus: "unpaid" },
    });
    expect(r.stockRestored).toBe(true);
    expect(await stockOf(db, p.id)).toBe(5);
  });

  it("mismatched: ConflictError, order not cancelled, stock not restored, no history", async () => {
    const p = await insertProduct(db, { stock: 5 });
    const placed = await placeOrder(db, [{ productId: p.id, quantity: 2 }]);
    const before = (await historyOf(db, placed.orderId)).length;
    const err = await rejection(
      cancelOrder(asDb(db), actor(), placed.orderId, { expected: { paymentStatus: "paid" } }),
    );
    expect(err).toBeInstanceOf(ConflictError);
    const o = await getOrder(db, placed.orderId);
    expect(o.status).toBe("pending");
    expect(o.stockRestoredAt).toBeNull();
    expect(await stockOf(db, p.id)).toBe(3);
    expect(await historyOf(db, placed.orderId)).toHaveLength(before);
  });

  it("an already-cancelled order with expected pending is a conflict (stock is never restored twice)", async () => {
    const p = await insertProduct(db, { stock: 5 });
    const placed = await placeOrder(db, [{ productId: p.id, quantity: 2 }]);
    await cancelOrder(asDb(db), actor(), placed.orderId);
    const err = await rejection(cancelOrder(asDb(db), actor(), placed.orderId, { expected: { status: "pending" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(await stockOf(db, p.id)).toBe(5);
  });
});

describe("updatePaymentStatus expected (AI-11)", () => {
  it("absent: old behaviour", async () => {
    const o = await bareOrder(db);
    expect(await updatePaymentStatus(asDb(db), actor(), o.id, "paid")).toMatchObject({ paymentStatus: "paid", changed: true });
  });

  it("matching expected applies", async () => {
    const o = await bareOrder(db);
    const r = await updatePaymentStatus(asDb(db), actor(), o.id, "paid", { expected: { paymentStatus: "unpaid" } });
    expect(r.changed).toBe(true);
  });

  it("mismatched payment status: ConflictError and no write", async () => {
    const o = await bareOrder(db, { paymentStatus: "failed" });
    const err = await rejection(updatePaymentStatus(asDb(db), actor(), o.id, "paid", { expected: { paymentStatus: "unpaid" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("failed");
  });

  it("mismatched order status also conflicts", async () => {
    const o = await bareOrder(db, { status: "shipped" });
    const err = await rejection(updatePaymentStatus(asDb(db), actor(), o.id, "paid", { expected: { status: "pending" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("unpaid");
  });
});
