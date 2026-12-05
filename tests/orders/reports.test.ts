// Dashboard revenue (decisions.md): sum of total_amount where payment_status = 'paid'
// AND status <> 'cancelled'. Cancelled-but-paid orders must not count anywhere.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { getOrderStats } from "@/features/orders/services/order-queries";
import {
  getDailySales,
  getDashboardSummary,
  getLowStockProducts,
} from "@/features/orders/services/order-reports";
import { ForbiddenError } from "@/lib/errors";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";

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

const admin = {
  id: "a",
  email: "",
  firstName: "",
  lastName: "",
  name: "",
  phone: null,
  role: "admin",
  status: "active",
  isAnonymous: false,
} as never;
const customerActor = { ...(admin as object), role: "customer" } as never;

async function seed() {
  const c = await insertUser(db);
  await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", subtotal: "100.00", totalAmount: "100.00" });
  await insertOrder(db, c.id, { paymentStatus: "paid", status: "processing", subtotal: "50.00", totalAmount: "50.00" });
  await insertOrder(db, c.id, { paymentStatus: "paid", status: "cancelled", subtotal: "900.00", totalAmount: "900.00" }); // refund pending
  await insertOrder(db, c.id, { paymentStatus: "unpaid", status: "pending", subtotal: "70.00", totalAmount: "70.00" });
  await insertOrder(db, c.id, { paymentStatus: "unpaid", status: "cancelled", subtotal: "30.00", totalAmount: "30.00" });
}

describe("revenue excludes cancelled-but-paid orders", () => {
  it("getOrderStats.revenueCents", async () => {
    await seed();
    const s = await getOrderStats(asDb(db), { id: "a", role: "admin", status: "active" });
    expect(s.revenueCents).toBe(15000);
    expect(s.totalOrders).toBe(5);
    expect(s.countsByStatus.cancelled).toBe(2);
  });

  it("getDashboardSummary paidOrders / average", async () => {
    await seed();
    const s = await getDashboardSummary(asDb(db), admin);
    expect(s.paidOrders).toBe(2);
    expect(s.averageOrderCents).toBe(7500);
  });

  it("getDailySales buckets only non-cancelled paid orders", async () => {
    await seed();
    const points = await getDailySales(asDb(db), admin, 7);
    expect(points).toHaveLength(7);
    const today = points[points.length - 1];
    expect(today.orders).toBe(2);
    expect(today.revenueCents).toBe(15000);
    expect(points.reduce((n, p) => n + p.revenueCents, 0)).toBe(15000);
  });

  it("empty database is all zeros", async () => {
    expect(await getDashboardSummary(asDb(db), admin)).toEqual({ paidOrders: 0, averageOrderCents: 0 });
    const pts = await getDailySales(asDb(db), admin, 3);
    expect(pts.every((p) => p.revenueCents === 0 && p.orders === 0)).toBe(true);
  });

  it("getDailySales clamps the day range and is zero-filled oldest first", async () => {
    expect(await getDailySales(asDb(db), admin, 0)).toHaveLength(1);
    expect(await getDailySales(asDb(db), admin, 1000)).toHaveLength(90);
    const p = await getDailySales(asDb(db), admin, 5);
    expect(p.map((x) => x.date)).toEqual([...p.map((x) => x.date)].sort());
  });

  it("orders older than the window are not counted", async () => {
    const c = await insertUser(db);
    const o = await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", subtotal: "40.00", totalAmount: "40.00" });
    await db.execute(sql`update orders set created_at = now() - interval '30 days' where id = ${o.id}`);
    const pts = await getDailySales(asDb(db), admin, 14);
    expect(pts.reduce((n, p) => n + p.revenueCents, 0)).toBe(0);
  });

  it("report entry points reject non-admins", async () => {
    expect(await rejection(getDashboardSummary(asDb(db), customerActor))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getDailySales(asDb(db), customerActor))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getLowStockProducts(asDb(db), customerActor))).toBeInstanceOf(ForbiddenError);
  });
});

describe("getLowStockProducts (INV-08)", () => {
  it("lists only active products at or below the threshold, lowest first, honouring limit", async () => {
    await insertProduct(db, { name: "Plenty", stock: 6 });
    await insertProduct(db, { name: "Edge", stock: 5 });
    await insertProduct(db, { name: "Out", stock: 0 });
    await insertProduct(db, { name: "Low", stock: 2 });
    await insertProduct(db, { name: "Hidden", stock: 1, status: "inactive" });
    await insertProduct(db, { name: "Gone", stock: 1, status: "archived" });
    const list = await getLowStockProducts(asDb(db), admin);
    expect(list.map((p) => p.name)).toEqual(["Out", "Low", "Edge"]);
    expect(await getLowStockProducts(asDb(db), admin, 2)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// D14 / AI-04: Asia/Manila days and the admin assistant's date-range reports.
// ---------------------------------------------------------------------------
import { orderItems } from "@/lib/db/schema";
import {
  MAX_REPORT_DAYS,
  assertReportRange,
  getOrdersBreakdown,
  getSalesSummary,
  getTopProducts,
} from "@/features/orders/services/order-reports";
import { ValidationError } from "@/lib/errors";

const Z = (iso: string) => new Date(iso);

describe("getDailySales uses Asia/Manila days (D14)", () => {
  // created_at is moved relative to the DB clock so the test is independent of
  // wall-clock time. "01:00 Manila today" is 17:00Z the previous UTC day.
  async function setCreated(id: string, manilaOffset: string) {
    await db.execute(sql`
      update orders
      set created_at = (((now() at time zone 'Asia/Manila')::date::timestamp + ${manilaOffset}::interval) at time zone 'Asia/Manila')
      where id = ${id}`);
  }
  const manilaToday = async () =>
    ((await db.execute(sql`select to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') as d`)).rows[0] as { d: string }).d;

  it("an order at 17:00Z (01:00 Manila next day) belongs to the Manila day, not the UTC day", async () => {
    const c = await insertUser(db);
    const early = await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", subtotal: "10.00", totalAmount: "10.00" });
    const late = await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", subtotal: "5.00", totalAmount: "5.00" });
    await setCreated(early.id, "1 hour"); // 01:00 Manila today = 17:00Z yesterday
    await setCreated(late.id, "-30 minutes"); // 23:30 Manila yesterday = 15:30Z yesterday
    const pts = await getDailySales(asDb(db), admin, 3);
    const today = pts[pts.length - 1];
    const yesterday = pts[pts.length - 2];
    expect(today.date).toBe(await manilaToday());
    expect(today.revenueCents).toBe(1000);
    expect(yesterday.revenueCents).toBe(500);
    expect(yesterday.orders).toBe(1);
  });
});

describe("KPI today / this week use the Manila day (D14)", () => {
  async function setCreatedSql(id: string, expr: ReturnType<typeof sql>) {
    await db.execute(sql`update orders set created_at = ${expr} where id = ${id}`);
  }
  const manilaMidnight = sql`((now() at time zone 'Asia/Manila')::date::timestamp)`;
  const manilaMonday = sql`(date_trunc('week', now() at time zone 'Asia/Manila'))`;

  it("ordersToday: 00:30 Manila today counts, 23:30 Manila yesterday does not", async () => {
    const c = await insertUser(db);
    const a = await insertOrder(db, c.id);
    const b = await insertOrder(db, c.id);
    await setCreatedSql(a.id, sql`((${manilaMidnight} + interval '30 minutes') at time zone 'Asia/Manila')`);
    await setCreatedSql(b.id, sql`((${manilaMidnight} - interval '30 minutes') at time zone 'Asia/Manila')`);
    const s = await getOrderStats(asDb(db), { id: "a", role: "admin", status: "active" });
    expect(s.ordersToday).toBe(1);
  });

  it("ordersThisWeek: Monday 00:30 Manila counts, Sunday 23:30 Manila before does not", async () => {
    const c = await insertUser(db);
    const a = await insertOrder(db, c.id);
    const b = await insertOrder(db, c.id);
    await setCreatedSql(a.id, sql`((${manilaMonday} + interval '30 minutes') at time zone 'Asia/Manila')`);
    await setCreatedSql(b.id, sql`((${manilaMonday} - interval '30 minutes') at time zone 'Asia/Manila')`);
    const s = await getOrderStats(asDb(db), { id: "a", role: "admin", status: "active" });
    expect(s.ordersThisWeek).toBe(1);
  });
});

describe("assertReportRange (AI-04)", () => {
  it("accepts a single day and exactly 92 days", () => {
    expect(() => assertReportRange({ from: "2024-01-01", to: "2024-01-01" })).not.toThrow();
    expect(() => assertReportRange({ from: "2024-01-01", to: "2024-04-01" })).not.toThrow(); // 92 days in a leap year
  });
  it("rejects 93 days, from > to, and malformed or impossible dates", () => {
    expect(MAX_REPORT_DAYS).toBe(92);
    expect(() => assertReportRange({ from: "2024-01-01", to: "2024-04-02" })).toThrow(ValidationError);
    expect(() => assertReportRange({ from: "2024-02-02", to: "2024-02-01" })).toThrow(ValidationError);
    expect(() => assertReportRange({ from: "yesterday", to: "2024-02-01" })).toThrow(ValidationError);
    expect(() => assertReportRange({ from: "2024-1-1", to: "2024-01-02" })).toThrow(ValidationError);
  });
});

describe("assertReportRange impossible calendar dates (AI-04)", () => {
  it("rejects 2024-02-30 with a ValidationError (the doc comment promises real dates only)", () => {
    expect(() => assertReportRange({ from: "2024-02-30", to: "2024-03-01" })).toThrow(ValidationError);
  });
});

describe("getSalesSummary (AI-04)", () => {
  it("counts only paid, non-cancelled orders; revenue and average are exact cents", async () => {
    const c = await insertUser(db);
    const m = (n: string) => ({ subtotal: n, totalAmount: n });
    await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", createdAt: Z("2024-03-10T04:00:00Z"), ...m("10.10") });
    await insertOrder(db, c.id, { paymentStatus: "paid", status: "processing", createdAt: Z("2024-03-11T04:00:00Z"), ...m("20.20") });
    await insertOrder(db, c.id, { paymentStatus: "paid", status: "shipped", createdAt: Z("2024-03-11T05:00:00Z"), ...m("0.05") });
    await insertOrder(db, c.id, { paymentStatus: "paid", status: "cancelled", createdAt: Z("2024-03-10T04:00:00Z"), ...m("999.00") });
    await insertOrder(db, c.id, { paymentStatus: "unpaid", status: "pending", createdAt: Z("2024-03-10T04:00:00Z"), ...m("77.00") });
    await insertOrder(db, c.id, { paymentStatus: "refunded", status: "cancelled", createdAt: Z("2024-03-10T04:00:00Z"), ...m("55.00") });
    const r = await getSalesSummary(asDb(db), admin, { from: "2024-03-10", to: "2024-03-12" });
    expect(r.orders).toBe(3);
    expect(r.revenueCents).toBe(3035);
    expect(r.averageOrderCents).toBe(1012); // 1011.67 rounded
    expect(r.daily.map((d) => d.date)).toEqual(["2024-03-10", "2024-03-11", "2024-03-12"]);
    expect(r.daily.map((d) => d.revenueCents)).toEqual([1010, 2025, 0]);
    expect(r.daily.map((d) => d.orders)).toEqual([1, 2, 0]);
  });

  it("buckets by Manila day and respects both range edges", async () => {
    const c = await insertUser(db);
    const paid = { paymentStatus: "paid", status: "delivered", subtotal: "1.00", totalAmount: "1.00" } as const;
    await insertOrder(db, c.id, { ...paid, createdAt: Z("2024-03-09T15:59:59Z") }); // 03-09 Manila: out
    await insertOrder(db, c.id, { ...paid, createdAt: Z("2024-03-09T16:00:00Z") }); // 03-10 00:00 Manila: in
    await insertOrder(db, c.id, { ...paid, createdAt: Z("2024-03-10T15:59:59Z") }); // 03-10 23:59:59 Manila: in
    await insertOrder(db, c.id, { ...paid, createdAt: Z("2024-03-10T16:00:00Z") }); // 03-11 Manila: out
    const r = await getSalesSummary(asDb(db), admin, { from: "2024-03-10", to: "2024-03-10" });
    expect(r.orders).toBe(2);
    expect(r.daily).toHaveLength(1);
  });

  it("an empty range is zero (average 0, not NaN)", async () => {
    const r = await getSalesSummary(asDb(db), admin, { from: "2024-03-10", to: "2024-03-12" });
    expect(r).toMatchObject({ orders: 0, revenueCents: 0, averageOrderCents: 0 });
    expect(r.daily).toHaveLength(3);
  });

  it("rejects ranges over 92 days and from > to", async () => {
    expect(await rejection(getSalesSummary(asDb(db), admin, { from: "2024-01-01", to: "2024-04-02" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(getSalesSummary(asDb(db), admin, { from: "2024-03-02", to: "2024-03-01" }))).toBeInstanceOf(ValidationError);
  });
});

describe("getTopProducts (AI-04)", () => {
  async function seedSales() {
    const c = await insertUser(db);
    const cheap = await insertProduct(db, { name: "Cheap Many", amount: "1.00" });
    const dear = await insertProduct(db, { name: "Dear Few", amount: "100.00" });
    const mid = await insertProduct(db, { name: "Mid", amount: "10.00" });
    const sold = async (productId: string, name: string, unit: string, qty: number, over: Partial<typeof import("@/lib/db/schema").orders.$inferInsert> = {}) => {
      const total = (Number(unit) * qty).toFixed(2);
      const o = await insertOrder(db, c.id, {
        paymentStatus: "paid",
        status: "delivered",
        subtotal: total,
        totalAmount: total,
        createdAt: Z("2024-03-10T04:00:00Z"),
        ...over,
      });
      await db.insert(orderItems).values({ orderId: o.id, productId, productName: name, unitPrice: unit, quantity: qty, lineTotal: total });
    };
    await sold(cheap.id, "Cheap Many", "1.00", 50); // 50 units, 50.00
    await sold(dear.id, "Dear Few", "100.00", 2); // 2 units, 200.00
    await sold(mid.id, "Mid", "10.00", 10); // 10 units, 100.00
    // Excluded: cancelled, unpaid, out of range.
    await sold(cheap.id, "Cheap Many", "1.00", 1000, { status: "cancelled" });
    await sold(dear.id, "Dear Few", "100.00", 50, { paymentStatus: "unpaid", status: "pending" });
    await sold(mid.id, "Mid", "10.00", 500, { createdAt: Z("2024-03-20T04:00:00Z") });
    return { cheap, dear, mid };
  }
  const range = { from: "2024-03-10", to: "2024-03-12" };

  it("ranks by revenue by default and by quantity on request, in exact cents", async () => {
    await seedSales();
    const byRev = await getTopProducts(asDb(db), admin, range);
    expect(byRev.map((r) => r.name)).toEqual(["Dear Few", "Mid", "Cheap Many"]);
    expect(byRev.map((r) => r.revenueCents)).toEqual([20000, 10000, 5000]);
    const byQty = await getTopProducts(asDb(db), admin, range, 10, "quantity");
    expect(byQty.map((r) => r.name)).toEqual(["Cheap Many", "Mid", "Dear Few"]);
    expect(byQty.map((r) => r.quantity)).toEqual([50, 10, 2]);
  });

  it("respects the limit and caps it at 20", async () => {
    await seedSales();
    expect(await getTopProducts(asDb(db), admin, range, 2)).toHaveLength(2);
    expect(await getTopProducts(asDb(db), admin, range, 0)).toHaveLength(1); // clamped to >= 1
    const c = await insertUser(db);
    for (let i = 0; i < 25; i++) {
      const p = await insertProduct(db, { name: `P${i}` });
      const o = await insertOrder(db, c.id, { paymentStatus: "paid", status: "delivered", createdAt: Z("2024-03-11T04:00:00Z") });
      await db.insert(orderItems).values({ orderId: o.id, productId: p.id, productName: `P${i}`, unitPrice: "10.00", quantity: 1, lineTotal: "10.00" });
    }
    expect(await getTopProducts(asDb(db), admin, range, 1000)).toHaveLength(20);
  });

  it("rejects bad ranges", async () => {
    expect(await rejection(getTopProducts(asDb(db), admin, { from: "2024-01-01", to: "2024-06-01" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(getTopProducts(asDb(db), admin, { from: "2024-03-12", to: "2024-03-10" }))).toBeInstanceOf(ValidationError);
  });
});

describe("getOrdersBreakdown (AI-04)", () => {
  it("groups by status and by payment method + status; counts every status in range", async () => {
    const c = await insertUser(db);
    const mk = (over: Record<string, unknown>) =>
      insertOrder(db, c.id, { createdAt: Z("2024-03-10T04:00:00Z"), subtotal: "10.00", totalAmount: "10.00", ...over });
    await mk({ status: "pending", paymentMethod: "cod", paymentStatus: "unpaid" });
    await mk({ status: "pending", paymentMethod: "cod", paymentStatus: "unpaid" });
    await mk({ status: "delivered", paymentMethod: "cod", paymentStatus: "paid", totalAmount: "25.50", subtotal: "25.50" });
    await mk({ status: "cancelled", paymentMethod: "stripe", paymentStatus: "refunded" });
    await insertOrder(db, c.id, { createdAt: Z("2024-03-30T04:00:00Z") }); // out of range
    const r = await getOrdersBreakdown(asDb(db), admin, { from: "2024-03-10", to: "2024-03-12" });
    expect(r.totalOrders).toBe(4);
    expect(r.totalCents).toBe(1000 + 1000 + 2550 + 1000);
    expect(r.byStatus).toEqual([
      { status: "cancelled", orders: 1, totalCents: 1000 },
      { status: "delivered", orders: 1, totalCents: 2550 },
      { status: "pending", orders: 2, totalCents: 2000 },
    ]);
    expect(r.byPayment).toEqual([
      { paymentMethod: "cod", paymentStatus: "paid", orders: 1, totalCents: 2550 },
      { paymentMethod: "cod", paymentStatus: "unpaid", orders: 2, totalCents: 2000 },
      { paymentMethod: "stripe", paymentStatus: "refunded", orders: 1, totalCents: 1000 },
    ]);
  });

  it("is empty for an empty range and rejects bad ranges", async () => {
    const r = await getOrdersBreakdown(asDb(db), admin, { from: "2024-03-10", to: "2024-03-12" });
    expect(r).toMatchObject({ totalOrders: 0, totalCents: 0, byStatus: [], byPayment: [] });
    expect(await rejection(getOrdersBreakdown(asDb(db), admin, { from: "2024-01-01", to: "2024-06-01" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(getOrdersBreakdown(asDb(db), admin, { from: "2024-03-12", to: "2024-03-10" }))).toBeInstanceOf(ValidationError);
  });
});

describe("range reports and low-stock threshold reject non-admins (AUTH-05)", () => {
  const range = { from: "2024-03-10", to: "2024-03-12" };
  it("getSalesSummary / getTopProducts / getOrdersBreakdown / getLowStockProducts", async () => {
    const inactive = { ...(admin as object), status: "inactive" } as never;
    for (const actor of [customerActor, inactive, null as never]) {
      expect(await rejection(getSalesSummary(asDb(db), actor, range))).toBeInstanceOf(Error);
      expect(await rejection(getTopProducts(asDb(db), actor, range))).toBeInstanceOf(Error);
      expect(await rejection(getOrdersBreakdown(asDb(db), actor, range))).toBeInstanceOf(Error);
    }
    expect(await rejection(getSalesSummary(asDb(db), customerActor, range))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getTopProducts(asDb(db), customerActor, range))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getOrdersBreakdown(asDb(db), customerActor, range))).toBeInstanceOf(ForbiddenError);
  });

  it("getLowStockProducts honours a custom threshold", async () => {
    await insertProduct(db, { name: "A", stock: 0 });
    await insertProduct(db, { name: "B", stock: 8 });
    await insertProduct(db, { name: "C", stock: 11 });
    expect((await getLowStockProducts(asDb(db), admin, 10, 10)).map((p) => p.name)).toEqual(["A", "B"]);
    expect((await getLowStockProducts(asDb(db), admin, 10, 0)).map((p) => p.name)).toEqual(["A"]);
  });
});
