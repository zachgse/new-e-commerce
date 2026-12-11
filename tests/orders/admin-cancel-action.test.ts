// Admin cancel-from-list guard (adminCancelOrderSchema + adminCancelOrderAction) and needsRefund.
// ORD-09/10, INV-06/07, AUTH-05. Service-level guard is covered in expected-guard.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders } from "@/lib/db/schema";
import { ORDER_STATUSES, PAYMENT_STATUSES, type OrderStatus, type PaymentStatus } from "@/lib/domain/constants";
import { adminCancelOrderSchema } from "@/features/orders/schemas";
import { needsRefund } from "@/features/orders/labels";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { getOrder, historyOf, stockOf } from "../helpers/orders";
import { placeOrder } from "../helpers/assistant";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  send: undefined as unknown as ReturnType<typeof vi.fn>,
  user: null as null | { id: string; role: "customer" | "admin"; status: string },
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/email", () => ({
  getEmailSender: () => ({ send: h.send }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    SHIPPING_FLAT_FEE: "0",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
    BETTER_AUTH_URL: "http://localhost:3000",
  }),
}));
vi.mock("@/features/payments", () => ({ getPaymentProvider: () => null, PAYMENT_CURRENCY: "PHP" }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    throw new Error("not used");
  },
  requireAdmin: async () => {
    const { UnauthorizedError } = await import("@/lib/errors");
    if (!h.user) throw new UnauthorizedError();
    if (h.user.role !== "admin") throw new UnauthorizedError();
    return h.user;
  },
}));

import { revalidatePath } from "next/cache";
import { adminCancelOrderAction } from "@/features/orders/actions";
import { getOrderStats } from "@/features/orders/services/order-queries";
import { getDailySales, getDashboardSummary } from "@/features/orders/services/order-reports";
import { updatePaymentStatus } from "@/features/orders/services/order-service";
import { asDb } from "../helpers/orders";

const ORDER_ID = "33333333-3333-4333-8333-333333333333";

describe("adminCancelOrderSchema", () => {
  it("accepts valid expectedStatus and expectedPaymentStatus", () => {
    const r = adminCancelOrderSchema.safeParse({
      orderId: ORDER_ID,
      reason: "Out of stock",
      expectedStatus: "pending",
      expectedPaymentStatus: "unpaid",
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data).toMatchObject({ expectedStatus: "pending", expectedPaymentStatus: "unpaid" });
  });

  it("accepts both expected fields missing", () => {
    const r = adminCancelOrderSchema.safeParse({ orderId: ORDER_ID });
    expect(r.success).toBe(true);
    expect(r.success && r.data.expectedStatus).toBeUndefined();
    expect(r.success && r.data.expectedPaymentStatus).toBeUndefined();
  });

  it.each([["bogus"], [""], ["PENDING"], [1], [null]])("rejects unknown expectedStatus %j", (v) => {
    expect(adminCancelOrderSchema.safeParse({ orderId: ORDER_ID, expectedStatus: v }).success).toBe(false);
  });

  it.each([["bogus"], [""], ["PAID"], [1], [null]])("rejects unknown expectedPaymentStatus %j", (v) => {
    expect(adminCancelOrderSchema.safeParse({ orderId: ORDER_ID, expectedPaymentStatus: v }).success).toBe(false);
  });

  it("accepts a 300-char reason and rejects 301", () => {
    expect(adminCancelOrderSchema.safeParse({ orderId: ORDER_ID, reason: "x".repeat(300) }).success).toBe(true);
    expect(adminCancelOrderSchema.safeParse({ orderId: ORDER_ID, reason: "x".repeat(301) }).success).toBe(false);
  });

  it("rejects an invalid order id", () => {
    expect(adminCancelOrderSchema.safeParse({ orderId: "nope" }).success).toBe(false);
  });
});

describe("adminCancelOrderAction (stale-row guard)", () => {
  let db: TestDb;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    h.db = db;
  });
  afterAll(async () => {
    await close();
  });

  let productId: string;
  beforeEach(async () => {
    await truncateAll(db);
    const admin = await insertUser(db, { role: "admin" });
    h.user = { id: admin.id, role: "admin", status: "active" };
    h.send = vi.fn(async () => {});
    vi.mocked(revalidatePath).mockClear();
    const p = await insertProduct(db, { stock: 10 });
    productId = p.id;
  });

  /** A placed order (stock deducted: 10 -> 7). */
  async function place(over: { status?: string; paymentStatus?: string } = {}) {
    const { orderId } = await placeOrder(db, [{ productId, quantity: 3 }]);
    if (over.status || over.paymentStatus) {
      await db
        .update(orders)
        .set(over as Partial<typeof orders.$inferInsert>)
        .where(eq(orders.id, orderId));
    }
    expect(await stockOf(db, productId)).toBeLessThanOrEqual(7);
    return orderId;
  }

  it("matching expected state cancels, restores stock once, stores the reason in history", async () => {
    const id = await place();
    const o = await getOrder(db, id);
    const res = await adminCancelOrderAction({
      orderId: id,
      reason: "Customer asked",
      expectedStatus: o.status,
      expectedPaymentStatus: o.paymentStatus,
    });
    expect(res).toMatchObject({ ok: true, data: { orderId: id, status: "cancelled", stockRestored: true } });
    expect((await getOrder(db, id)).status).toBe("cancelled");
    expect(await stockOf(db, productId)).toBe(10);
    const hist = (await historyOf(db, id)).filter((x) => x.status === "cancelled");
    expect(hist).toHaveLength(1);
    expect(hist[0].note).toContain("Customer asked");
  });

  it("a paid order stays paid after cancel and history carries the refund note", async () => {
    const id = await place({ paymentStatus: "paid" });
    const res = await adminCancelOrderAction({
      orderId: id,
      expectedStatus: "pending",
      expectedPaymentStatus: "paid",
    });
    expect(res).toMatchObject({ ok: true });
    const after = await getOrder(db, id);
    expect(after.status).toBe("cancelled");
    expect(after.paymentStatus).toBe("paid");
    expect(needsRefund(after.status as OrderStatus, after.paymentStatus as PaymentStatus)).toBe(true);
    const hist = (await historyOf(db, id)).filter((x) => x.status === "cancelled");
    expect(hist).toHaveLength(1);
    expect(hist[0].note).toMatch(/refund/i);
    expect(await stockOf(db, productId)).toBe(10);
  });

  it("stale expectedStatus (row said pending, order is processing) -> CONFLICT, nothing changes", async () => {
    const id = await place({ status: "processing" });
    const histBefore = (await historyOf(db, id)).length;
    const res = await adminCancelOrderAction({ orderId: id, expectedStatus: "pending" });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((await getOrder(db, id)).status).toBe("processing");
    expect(await stockOf(db, productId)).toBe(7);
    expect(await historyOf(db, id)).toHaveLength(histBefore);
  });

  it("stale expectedPaymentStatus (row said unpaid, order is now paid) -> CONFLICT, nothing changes", async () => {
    const id = await place({ paymentStatus: "paid" });
    const histBefore = (await historyOf(db, id)).length;
    const res = await adminCancelOrderAction({
      orderId: id,
      expectedStatus: "pending",
      expectedPaymentStatus: "unpaid",
    });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    const after = await getOrder(db, id);
    expect(after.status).toBe("pending");
    expect(after.paymentStatus).toBe("paid");
    expect(await stockOf(db, productId)).toBe(7);
    expect(await historyOf(db, id)).toHaveLength(histBefore);
  });

  it("stale expectedPaymentStatus alone (no expectedStatus) -> CONFLICT", async () => {
    const id = await place({ paymentStatus: "paid" });
    const res = await adminCancelOrderAction({ orderId: id, expectedPaymentStatus: "unpaid" });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((await getOrder(db, id)).status).toBe("pending");
    expect(await stockOf(db, productId)).toBe(7);
  });

  it("repeating the same call does not restore stock twice or add history", async () => {
    const id = await place();
    const input = { orderId: id, expectedStatus: "pending", expectedPaymentStatus: "unpaid" } as const;
    expect(await adminCancelOrderAction(input)).toMatchObject({ ok: true });
    expect(await stockOf(db, productId)).toBe(10);
    const histAfterFirst = (await historyOf(db, id)).length;
    // Second call from the same stale row: either CONFLICT or an idempotent no-op, never a second restore.
    await adminCancelOrderAction(input);
    expect(await stockOf(db, productId)).toBe(10);
    expect(await historyOf(db, id)).toHaveLength(histAfterFirst);
    // Without expected fields it is an idempotent success with no restore.
    expect(await adminCancelOrderAction({ orderId: id })).toMatchObject({
      ok: true,
      data: { stockRestored: false },
    });
    expect(await stockOf(db, productId)).toBe(10);
  });

  it("omitting expected fields keeps the old behaviour (cancels)", async () => {
    const id = await place({ status: "processing" });
    const res = await adminCancelOrderAction({ orderId: id });
    expect(res).toMatchObject({ ok: true, data: { status: "cancelled", stockRestored: true } });
    expect(await stockOf(db, productId)).toBe(10);
  });

  it.each(["shipped", "delivered"] as const)("a %s order is rejected even when expected matches", async (status) => {
    const id = await place({ status });
    const histBefore = (await historyOf(db, id)).length;
    const res = await adminCancelOrderAction({ orderId: id, expectedStatus: status, expectedPaymentStatus: "unpaid" });
    expect(res.ok).toBe(false);
    expect((await getOrder(db, id)).status).toBe(status);
    expect(await stockOf(db, productId)).toBe(7);
    expect(await historyOf(db, id)).toHaveLength(histBefore);
  });

  it("a non-admin is rejected and nothing changes", async () => {
    const id = await place();
    const c = await insertUser(db);
    h.user = { id: c.id, role: "customer", status: "active" };
    const res = await adminCancelOrderAction({ orderId: id, expectedStatus: "pending" });
    expect(res).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect((await getOrder(db, id)).status).toBe("pending");
    expect(await stockOf(db, productId)).toBe(7);
  });

  it("an unauthenticated caller is rejected", async () => {
    const id = await place();
    h.user = null;
    expect(await adminCancelOrderAction({ orderId: id })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect((await getOrder(db, id)).status).toBe("pending");
  });

  it("an over-long reason is a VALIDATION error and nothing changes", async () => {
    const id = await place();
    const res = await adminCancelOrderAction({ orderId: id, reason: "x".repeat(301) });
    expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
    expect((await getOrder(db, id)).status).toBe("pending");
    expect(await stockOf(db, productId)).toBe(7);
  });

  const sentMail = () => h.send.mock.calls.map((c) => c[0] as { subject: string; html: string; text: string });

  it("cancelling a paid order sends exactly one refund email; a repeat and a stale CONFLICT send none", async () => {
    const id = await place({ paymentStatus: "paid" });
    expect(await adminCancelOrderAction({ orderId: id, expectedPaymentStatus: "unpaid" })).toMatchObject({
      code: "CONFLICT",
    });
    expect(sentMail()).toHaveLength(0);
    expect(await adminCancelOrderAction({ orderId: id, expectedPaymentStatus: "paid" })).toMatchObject({ ok: true });
    expect(sentMail()).toHaveLength(1);
    expect(sentMail()[0].subject).toMatch(/cancel/i);
    expect(sentMail()[0].text).toContain("Your refund is being processed.");
    expect(sentMail()[0].html).toContain("Your refund is being processed.");
    await adminCancelOrderAction({ orderId: id });
    await adminCancelOrderAction({ orderId: id, expectedPaymentStatus: "paid" });
    expect(sentMail()).toHaveLength(1);
  });

  it("cancelling an unpaid order sends one email with no refund wording", async () => {
    const id = await place();
    expect(await adminCancelOrderAction({ orderId: id })).toMatchObject({ ok: true });
    expect(sentMail()).toHaveLength(1);
    expect(sentMail()[0].text).not.toMatch(/refund/i);
    expect(sentMail()[0].html).not.toMatch(/refund/i);
  });

  it("cancelling a paid order lowers sales totals by exactly that order; refunding changes nothing more", async () => {
    await place({ paymentStatus: "paid" });
    const b = await place({ paymentStatus: "paid" });
    const bTotal = Math.round(Number((await getOrder(db, b)).totalAmount) * 100);
    const admin = h.user as never;
    const snap = async () => {
      const [stats, summary, daily] = await Promise.all([
        getOrderStats(asDb(db), admin),
        getDashboardSummary(asDb(db), admin),
        getDailySales(asDb(db), admin),
      ]);
      const today = daily[daily.length - 1];
      return {
        revenue: stats.revenueCents,
        paid: summary.paidOrders,
        avg: summary.averageOrderCents,
        dRev: today.revenueCents,
        dOrders: today.orders,
      };
    };
    const before = await snap();
    expect(before.paid).toBe(2);
    vi.mocked(revalidatePath).mockClear();
    expect(
      await adminCancelOrderAction({ orderId: b, expectedStatus: "pending", expectedPaymentStatus: "paid" }),
    ).toMatchObject({ ok: true });
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/admin");
    const after = await snap();
    expect(after).toEqual({
      revenue: before.revenue - bTotal,
      paid: 1,
      avg: before.revenue - bTotal,
      dRev: before.dRev - bTotal,
      dOrders: before.dOrders - 1,
    });
    await updatePaymentStatus(asDb(db), admin, b, "refunded");
    expect(await snap()).toEqual(after);
  });
});

describe("needsRefund", () => {
  const cases = ORDER_STATUSES.flatMap((s) => PAYMENT_STATUSES.map((p) => [s, p] as const));
  it.each(cases)("%s + %s", (s, p) => {
    expect(needsRefund(s, p)).toBe(s === "cancelled" && p === "paid");
  });
});
