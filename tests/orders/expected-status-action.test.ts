// `expectedStatus` stale-row guard on updateOrderStatusAction (admin order list one-click action).
// Schema + action level; the service guard itself is covered in expected-guard.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { updateOrderStatusSchema } from "@/features/orders/schemas";
import { insertUser, truncateAll, type TestDb } from "../helpers/db";
import { getOrder, historyOf } from "../helpers/orders";
import { bareOrder } from "../helpers/assistant";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  user: null as null | { id: string; role: "customer" | "admin"; status: string },
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ SHIPPING_FLAT_FEE: "0" }) }));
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

import { updateOrderStatusAction } from "@/features/orders/actions";

const ORDER_ID = "33333333-3333-4333-8333-333333333333";

describe("updateOrderStatusSchema expectedStatus", () => {
  it("accepts a valid expectedStatus", () => {
    const r = updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status: "processing", expectedStatus: "pending" });
    expect(r.success && r.data.expectedStatus).toBe("pending");
  });

  it("accepts a missing expectedStatus", () => {
    const r = updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status: "processing" });
    expect(r.success).toBe(true);
    expect(r.success && r.data.expectedStatus).toBeUndefined();
  });

  it.each([["bogus"], [""], ["PENDING"], [1], [null]])("rejects unknown expectedStatus %j", (v) => {
    expect(
      updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status: "processing", expectedStatus: v }).success,
    ).toBe(false);
  });
});

describe("updateOrderStatusAction expectedStatus (stale-row guard)", () => {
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
    const admin = await insertUser(db, { role: "admin" });
    h.user = { id: admin.id, role: "admin", status: "active" };
  });

  it("matching expectedStatus advances the order and adds one history row", async () => {
    const o = await bareOrder(db, { status: "pending" });
    const res = await updateOrderStatusAction({ orderId: o.id, status: "processing", expectedStatus: "pending" });
    expect(res).toEqual({ ok: true, data: { orderId: o.id, status: "processing" } });
    expect((await getOrder(db, o.id)).status).toBe("processing");
    const hist = await historyOf(db, o.id);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ status: "processing" });
  });

  it("stale expectedStatus (already processing, row said pending) -> CONFLICT, no change, no history", async () => {
    const o = await bareOrder(db, { status: "processing" });
    const res = await updateOrderStatusAction({ orderId: o.id, status: "processing", expectedStatus: "pending" });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((await getOrder(db, o.id)).status).toBe("processing");
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("stale expectedStatus with a different target (processing->shipped requested from a pending row) -> CONFLICT", async () => {
    const o = await bareOrder(db, { status: "processing" });
    const res = await updateOrderStatusAction({
      orderId: o.id,
      status: "shipped",
      expectedStatus: "pending",
      shipment: { courier: "jnt_express", trackingNumber: "JT1234567890" },
    });
    expect(res).toMatchObject({ ok: false, code: "CONFLICT" });
    expect((await getOrder(db, o.id)).status).toBe("processing");
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("a second click from the same stale row conflicts after the first succeeded (no double history)", async () => {
    const o = await bareOrder(db, { status: "pending" });
    const input = { orderId: o.id, status: "processing", expectedStatus: "pending" };
    expect(await updateOrderStatusAction(input)).toMatchObject({ ok: true });
    expect(await updateOrderStatusAction(input)).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await historyOf(db, o.id)).toHaveLength(1);
  });

  it("omitting expectedStatus keeps the old behaviour (applies; repeat is an idempotent no-op)", async () => {
    const o = await bareOrder(db, { status: "pending" });
    expect(await updateOrderStatusAction({ orderId: o.id, status: "processing" })).toMatchObject({ ok: true });
    expect(await updateOrderStatusAction({ orderId: o.id, status: "processing" })).toMatchObject({ ok: true });
    expect((await getOrder(db, o.id)).status).toBe("processing");
    expect(await historyOf(db, o.id)).toHaveLength(1);
  });

  it("an unknown expectedStatus is a VALIDATION error and nothing changes", async () => {
    const o = await bareOrder(db, { status: "pending" });
    const res = await updateOrderStatusAction({ orderId: o.id, status: "processing", expectedStatus: "bogus" });
    expect(res).toMatchObject({ ok: false, code: "VALIDATION" });
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });

  it("a matching expectedStatus does not bypass the transition rules (pending -> delivered rejected)", async () => {
    const o = await bareOrder(db, { status: "pending" });
    const res = await updateOrderStatusAction({ orderId: o.id, status: "delivered", expectedStatus: "pending" });
    expect(res.ok).toBe(false);
    expect((await getOrder(db, o.id)).status).toBe("pending");
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("a non-admin is rejected even with a matching expectedStatus", async () => {
    const o = await bareOrder(db, { status: "pending" });
    const c = await insertUser(db);
    h.user = { id: c.id, role: "customer", status: "active" };
    const res = await updateOrderStatusAction({ orderId: o.id, status: "processing", expectedStatus: "pending" });
    expect(res).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });
});
