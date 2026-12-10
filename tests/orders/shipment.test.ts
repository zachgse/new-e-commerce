// D16: shipping requires a courier + tracking number; payment moves pending -> processing.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import {
  markOrderPaidByMaya,
  updateOrderStatus,
  updatePaymentStatus,
} from "@/features/orders/services/order-service";
import { shipmentSchema, trackingNumberSchema, updateOrderStatusSchema } from "@/features/orders/schemas";
import { ConflictError, ValidationError } from "@/lib/errors";
import { insertOrder, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, rejection } from "../helpers/orders";
import { auditRows } from "../helpers/audit";

const ORDER_ID = "33333333-3333-4333-8333-333333333333";
const OK = { courier: "jnt_express", trackingNumber: "JT1234567890" } as const;

describe("trackingNumberSchema / shipmentSchema (D16)", () => {
  it("accepts a valid number", () => {
    expect(shipmentSchema.parse(OK)).toEqual(OK);
  });

  it("trims and uppercases", () => {
    expect(trackingNumberSchema.parse("  jt-12ab34  ")).toBe("JT-12AB34");
  });

  it.each([["12345"], ["  abc  "], [""]])("rejects too short %j", (v) => {
    expect(trackingNumberSchema.safeParse(v).success).toBe(false);
  });

  it("accepts the 6 and 30 character boundaries and rejects 31", () => {
    expect(trackingNumberSchema.safeParse("A".repeat(6)).success).toBe(true);
    expect(trackingNumberSchema.safeParse("A".repeat(30)).success).toBe(true);
    expect(trackingNumberSchema.safeParse("A".repeat(31)).success).toBe(false);
  });

  it.each([["JT 123456"], ["JT_123456"], ["JT123456!"], ["JT123456\n7"], ["JTÄ123456"]])(
    "rejects bad characters %j",
    (v) => {
      expect(trackingNumberSchema.safeParse(v).success).toBe(false);
    },
  );

  it.each([[undefined], [null], [123456789]])("rejects a non-string %j", (v) => {
    expect(trackingNumberSchema.safeParse(v).success).toBe(false);
  });

  it("rejects an unknown courier", () => {
    expect(shipmentSchema.safeParse({ courier: "lbc", trackingNumber: "JT1234567890" }).success).toBe(false);
    expect(shipmentSchema.safeParse({ trackingNumber: "JT1234567890" }).success).toBe(false);
  });

  it("updateOrderStatusSchema: shipment is required when shipped, error on shipment.trackingNumber", () => {
    const r = updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status: "shipped" });
    expect(r.success).toBe(false);
    expect(!r.success && r.error.issues.some((i) => i.path.join(".") === "shipment.trackingNumber")).toBe(true);
  });

  it("updateOrderStatusSchema: accepts shipped with a shipment and normalizes it", () => {
    const r = updateOrderStatusSchema.safeParse({
      orderId: ORDER_ID,
      status: "shipped",
      shipment: { courier: "jnt_express", trackingNumber: " jt1234567890 " },
    });
    expect(r.success && r.data.shipment).toEqual(OK);
  });

  it.each(["pending", "processing", "delivered", "cancelled"])(
    "updateOrderStatusSchema: a shipment is rejected for status %s",
    (status) => {
      const r = updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status, shipment: OK });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.issues.some((i) => i.path.join(".") === "shipment.trackingNumber")).toBe(true);
    },
  );

  it("updateOrderStatusSchema: non-shipped statuses still validate without a shipment", () => {
    expect(updateOrderStatusSchema.safeParse({ orderId: ORDER_ID, status: "processing" }).success).toBe(true);
  });
});

describe("D16 service behavior", () => {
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

  async function seed(over: Parameters<typeof insertOrder>[2] = {}) {
    const admin = await insertUser(db, { role: "admin" });
    const customer = await insertUser(db);
    const o = await insertOrder(db, customer.id, over);
    return { o, admin, actor: { id: admin.id, role: "admin" as const, status: "active" } };
  }

  describe("shipping", () => {
    it("stores courier, tracking number and shipped_at; writes history note and audit changes", async () => {
      const { o, actor } = await seed({ status: "processing" });
      const r = await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, {
        shipment: { courier: "jnt_express", trackingNumber: "JT1234567890" },
      });
      expect(r).toMatchObject({ status: "shipped", changed: true });
      const row = await getOrder(db, o.id);
      expect(row).toMatchObject({ status: "shipped", courier: "jnt_express", trackingNumber: "JT1234567890" });
      expect(row.shippedAt).toBeInstanceOf(Date);
      const h = await historyOf(db, o.id);
      expect(h).toHaveLength(1);
      expect(h[0]).toMatchObject({
        status: "shipped",
        changedBy: actor.id,
        note: "Shipped via J&T Express, tracking no. JT1234567890",
      });
      const [a] = await auditRows(db);
      expect(a.action).toBe("order.status_change");
      expect(a.changes).toMatchObject({
        status: { from: "processing", to: "shipped" },
        courier: { from: null, to: "jnt_express" },
        trackingNumber: { from: null, to: "JT1234567890" },
      });
    });

    it("appends the admin note after the tracking note", async () => {
      const { o, actor } = await seed({ status: "processing" });
      await updateOrderStatus(asDb(db), actor, o.id, "shipped", "  left at the hub ", { shipment: OK });
      expect((await historyOf(db, o.id))[0].note).toBe(
        "Shipped via J&T Express, tracking no. JT1234567890. left at the hub",
      );
    });

    it("normalizes the tracking number again at the service (trim + uppercase)", async () => {
      const { o, actor } = await seed({ status: "processing" });
      await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, {
        shipment: { courier: "jnt_express", trackingNumber: " jt-9876ab " },
      });
      expect((await getOrder(db, o.id)).trackingNumber).toBe("JT-9876AB");
    });

    it("missing shipment -> ValidationError on shipment.trackingNumber, nothing changes", async () => {
      const { o, actor } = await seed({ status: "processing" });
      const e = await rejection(updateOrderStatus(asDb(db), actor, o.id, "shipped"));
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.fieldErrors).toHaveProperty(["shipment.trackingNumber"]);
      const row = await getOrder(db, o.id);
      expect(row).toMatchObject({ status: "processing", courier: null, trackingNumber: null, shippedAt: null });
      expect(await historyOf(db, o.id)).toHaveLength(0);
      expect(await auditRows(db)).toHaveLength(0);
    });

    it.each([["short", "AB1"], ["bad chars", "JT 12345 67"], ["empty", ""]])(
      "invalid tracking (%s) -> ValidationError, nothing changes",
      async (_n, trackingNumber) => {
        const { o, actor } = await seed({ status: "processing" });
        const e = await rejection(
          updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, {
            shipment: { courier: "jnt_express", trackingNumber },
          }),
        );
        expect(e).toBeInstanceOf(ValidationError);
        expect((await getOrder(db, o.id)).status).toBe("processing");
        expect(await historyOf(db, o.id)).toHaveLength(0);
      },
    );

    it("a shipment with any other target status is rejected and nothing changes", async () => {
      const { o, actor } = await seed({ status: "pending" });
      const e = await rejection(
        updateOrderStatus(asDb(db), actor, o.id, "processing", undefined, { shipment: OK }),
      );
      expect(e).toBeInstanceOf(ValidationError);
      const row = await getOrder(db, o.id);
      expect(row).toMatchObject({ status: "pending", trackingNumber: null });
      expect(await historyOf(db, o.id)).toHaveLength(0);
    });

    it("a shipment sent with cancelled is rejected and does not cancel", async () => {
      const { o, actor } = await seed({ status: "pending" });
      const e = await rejection(updateOrderStatus(asDb(db), actor, o.id, "cancelled", undefined, { shipment: OK }));
      expect(e).toBeInstanceOf(ValidationError);
      expect((await getOrder(db, o.id)).status).toBe("pending");
    });

    it("an invalid transition to shipped is still a ConflictError (checked before the shipment)", async () => {
      const { o, actor } = await seed({ status: "pending" });
      // with a valid shipment
      expect(
        await rejection(updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, { shipment: OK })),
      ).toBeInstanceOf(ConflictError);
      // and without one: still the conflict, not a validation error
      expect(await rejection(updateOrderStatus(asDb(db), actor, o.id, "shipped"))).toBeInstanceOf(ConflictError);
      expect(await getOrder(db, o.id)).toMatchObject({ status: "pending", trackingNumber: null });
    });

    it("a stale expected status is a ConflictError, no tracking is stored", async () => {
      const { o, actor } = await seed({ status: "processing" });
      const e = await rejection(
        updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, {
          shipment: OK,
          expected: { status: "pending" },
        }),
      );
      expect(e).toBeInstanceOf(ConflictError);
      expect(await getOrder(db, o.id)).toMatchObject({ status: "processing", trackingNumber: null, courier: null });
    });

    it("a repeated ship request on a shipped order is an idempotent no-op and keeps the first tracking", async () => {
      const { o, actor } = await seed({ status: "processing" });
      await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, { shipment: OK });
      const again = await updateOrderStatus(asDb(db), actor, o.id, "shipped", undefined, {
        shipment: { courier: "jnt_express", trackingNumber: "OTHER-999999" },
      });
      expect(again.changed).toBe(false);
      expect((await getOrder(db, o.id)).trackingNumber).toBe("JT1234567890");
      expect(await historyOf(db, o.id)).toHaveLength(1);
    });
  });

  describe("admin payment -> processing", () => {
    it("paid on a pending order moves it to processing with two history rows and audit changes", async () => {
      const { o, actor } = await seed({ status: "pending" });
      expect(await updatePaymentStatus(asDb(db), actor, o.id, "paid")).toMatchObject({ changed: true, paymentStatus: "paid" });
      expect(await getOrder(db, o.id)).toMatchObject({ status: "processing", paymentStatus: "paid" });
      const h = await historyOf(db, o.id);
      expect(h).toHaveLength(2);
      const proc = h.find((x) => x.status === "processing");
      expect(proc).toMatchObject({ note: "Payment received; order is now being processed.", changedBy: actor.id });
      expect(h.some((x) => /unpaid -> paid/.test(x.note ?? ""))).toBe(true);
      const audit = await auditRows(db);
      expect(audit).toHaveLength(1);
      expect(audit[0].changes).toMatchObject({
        paymentStatus: { from: "unpaid", to: "paid" },
        status: { from: "pending", to: "processing" },
      });
    });

    it.each(["processing", "shipped", "delivered", "cancelled"] as const)(
      "paid on a %s order keeps its status",
      async (status) => {
        const { o, actor } = await seed({ status, paymentMethod: "cod" });
        await updatePaymentStatus(asDb(db), actor, o.id, "paid");
        expect((await getOrder(db, o.id)).status).toBe(status);
        const h = await historyOf(db, o.id);
        expect(h).toHaveLength(1);
        expect(h.some((x) => x.status === "processing" && /being processed/.test(x.note ?? ""))).toBe(false);
        const [a] = await auditRows(db);
        expect(a.changes).toEqual({ paymentStatus: { from: "unpaid", to: "paid" } });
      },
    );

    it("a non-paid payment change on a pending order leaves it pending", async () => {
      const { o, actor } = await seed({ status: "pending" });
      await updatePaymentStatus(asDb(db), actor, o.id, "failed");
      expect((await getOrder(db, o.id)).status).toBe("pending");
    });

    it("a repeated paid request does not add history or move the order again", async () => {
      const { o, actor } = await seed({ status: "pending" });
      await updatePaymentStatus(asDb(db), actor, o.id, "paid");
      const r = await updatePaymentStatus(asDb(db), actor, o.id, "paid");
      expect(r.changed).toBe(false);
      expect(await historyOf(db, o.id)).toHaveLength(2);
    });
  });

  describe("Maya payment on non-pending orders", () => {
    const mayaOrderRow = (over: Parameters<typeof insertOrder>[2]) =>
      seed({ paymentMethod: "maya", subtotal: "100.00", totalAmount: "100.00", ...over });
    const ev = (orderId: string) => ({ orderId, amountCents: 10000, currency: "PHP" });

    it("cancelled order: paid keeps cancelled and keeps the refund note, no audit", async () => {
      const { o } = await mayaOrderRow({ status: "cancelled" });
      expect(await markOrderPaidByMaya(asDb(db), ev(o.id))).toBe("paid");
      expect(await getOrder(db, o.id)).toMatchObject({ status: "cancelled", paymentStatus: "paid" });
      const h = await historyOf(db, o.id);
      expect(h).toHaveLength(1);
      expect(h[0]).toMatchObject({ status: "cancelled", changedBy: null });
      expect(h[0].note).toMatch(/refund/i);
      expect(await auditRows(db)).toHaveLength(0);
    });

    it.each(["processing", "shipped", "delivered"] as const)("%s order: paid keeps its status", async (status) => {
      const { o } = await mayaOrderRow({ status });
      expect(await markOrderPaidByMaya(asDb(db), ev(o.id))).toBe("paid");
      expect((await getOrder(db, o.id)).status).toBe(status);
      const h = await historyOf(db, o.id);
      expect(h).toHaveLength(1);
      expect(h[0]).toMatchObject({ status, note: "Payment confirmed by Maya.", changedBy: null });
    });

    it("pending order: paid moves to processing with no audit row", async () => {
      const { o } = await mayaOrderRow({ status: "pending" });
      await markOrderPaidByMaya(asDb(db), ev(o.id));
      expect((await getOrder(db, o.id)).status).toBe("processing");
      expect(await auditRows(db)).toHaveLength(0);
    });
  });
});
