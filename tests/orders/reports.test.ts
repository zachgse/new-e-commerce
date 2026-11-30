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
