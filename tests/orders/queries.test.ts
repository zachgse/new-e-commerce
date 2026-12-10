// Order reads: ownership, guest lookup, admin list, stats (ORD-02, ORD-14, AUTH-04, D11).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders } from "@/lib/db/schema";
import { createOrder } from "@/features/orders/services/order-service";
import {
  ADMIN_ORDERS_PAGE_SIZE,
  ORDERS_PAGE_SIZE,
  getOrderDetail,
  getOrderStats,
  listOrders,
  listOrdersForUser,
  lookupGuestOrder,
  trackOrderByNumber,
} from "@/features/orders/services/order-queries";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, orderInput, rejection } from "../helpers/orders";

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

const adminViewer = (id: string) => ({ id, role: "admin" as const, status: "active" });

async function place(userId: string, qty = 1, over: Record<string, unknown> = {}) {
  const p = await insertProduct(db, { amount: "10.00", stock: 100, name: "Gadget", image: "/g.png" });
  const r = await createOrder(
    asDb(db),
    { id: userId, status: "active" },
    orderInput([{ productId: p.id, quantity: qty }], over),
    { shippingFeeCents: 0 },
  );
  return { ...r, product: p };
}

describe("listOrdersForUser (ORD-02, AUTH-04)", () => {
  it("returns only the caller's orders, newest first, with item counts", async () => {
    const a = await insertUser(db);
    const b = await insertUser(db);
    const first = await place(a.id, 2);
    const second = await place(a.id, 3);
    await place(b.id, 1);
    const page = await listOrdersForUser(asDb(db), a.id);
    expect(page.total).toBe(2);
    expect(page.items.map((o) => o.id).sort()).toEqual([first.orderId, second.orderId].sort());
    expect(page.items.every((o) => o.totalCents > 0)).toBe(true);
    const bPage = await listOrdersForUser(asDb(db), b.id);
    expect(bPage.total).toBe(1);
    expect(bPage.items.some((o) => o.id === first.orderId)).toBe(false);
  });

  // DEFECT (see report): the itemCount subquery renders as
  //   select sum("quantity") from "order_items" where "order_id" = "id"
  // so the unqualified "id" binds to order_items.id and the count is always 0.
  // Left failing on purpose; it must pass once the repository qualifies the column.
  it("item counts on the order list equal the summed line quantities (ORD-02)", async () => {
    const a = await insertUser(db);
    await place(a.id, 2);
    await place(a.id, 3);
    const page = await listOrdersForUser(asDb(db), a.id);
    expect(page.items.map((o) => o.itemCount).sort()).toEqual([2, 3]);
    const adm = await insertUser(db, { role: "admin" });
    const all = await listOrders(asDb(db), adminViewer(adm.id));
    expect(all.items.map((o) => o.itemCount).sort()).toEqual([2, 3]);
  });

  it("is empty for a user with no orders and paginates", async () => {
    const a = await insertUser(db);
    const empty = await listOrdersForUser(asDb(db), a.id);
    expect(empty).toMatchObject({ items: [], total: 0, totalPages: 1, page: 1 });
    for (let i = 0; i < ORDERS_PAGE_SIZE + 2; i++) await insertOrder(db, a.id);
    const p1 = await listOrdersForUser(asDb(db), a.id, 1);
    const p2 = await listOrdersForUser(asDb(db), a.id, 2);
    expect(p1.items).toHaveLength(ORDERS_PAGE_SIZE);
    expect(p2.items).toHaveLength(2);
    expect(p1.totalPages).toBe(2);
    // junk page numbers are clamped
    expect((await listOrdersForUser(asDb(db), a.id, -5)).page).toBe(1);
    expect((await listOrdersForUser(asDb(db), a.id, Number.NaN)).page).toBe(1);
  });
});

describe("getOrderDetail (AUTH-04)", () => {
  it("owner sees full detail incl. snapshot items, history, and can-cancel flag", async () => {
    const a = await insertUser(db);
    const o = await place(a.id, 2);
    const d = await getOrderDetail(asDb(db), { id: a.id, role: "customer" }, o.orderId);
    expect(d).toMatchObject({
      id: o.orderId,
      orderNumber: o.orderNumber,
      status: "pending",
      paymentStatus: "unpaid",
      subtotalCents: 2000,
      shippingFeeCents: 0,
      discountCents: 0,
      totalCents: 2000,
      itemCount: 2,
      customerCanCancel: true,
      viewerIsAdmin: false,
    });
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatchObject({ name: "Gadget", image: "/g.png", unitPriceCents: 1000, quantity: 2, lineTotalCents: 2000 });
    expect(d.history).toHaveLength(1);
  });

  it("customerCanCancel is false once the order leaves pending", async () => {
    const a = await insertUser(db);
    const o = await place(a.id);
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, o.orderId));
    expect((await getOrderDetail(asDb(db), { id: a.id, role: "customer" }, o.orderId)).customerCanCancel).toBe(false);
  });

  it("another customer gets NotFound, same as a missing order (no existence leak)", async () => {
    const a = await insertUser(db);
    const b = await insertUser(db);
    const o = await place(a.id);
    const stranger = await rejection(getOrderDetail(asDb(db), { id: b.id, role: "customer" }, o.orderId));
    const missing = await rejection(
      getOrderDetail(asDb(db), { id: b.id, role: "customer" }, "66666666-6666-4666-8666-666666666666"),
    );
    expect(stranger).toBeInstanceOf(NotFoundError);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(stranger.message).toBe(missing.message);
  });

  it("malformed ids are NotFound", async () => {
    const a = await insertUser(db);
    expect(await rejection(getOrderDetail(asDb(db), { id: a.id, role: "customer" }, "xyz"))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getOrderDetail(asDb(db), { id: a.id, role: "customer" }, "' or 1=1 --"))).toBeInstanceOf(NotFoundError);
  });

  it("an admin can view any order, with viewerIsAdmin and no owner-cancel flag", async () => {
    const a = await insertUser(db);
    const adm = await insertUser(db, { role: "admin" });
    const o = await place(a.id);
    const d = await getOrderDetail(asDb(db), { id: adm.id, role: "admin" }, o.orderId);
    expect(d.viewerIsAdmin).toBe(true);
    expect(d.customerCanCancel).toBe(false);
  });
});

describe("lookupGuestOrder (D11)", () => {
  it("needs order number AND email; email is case-insensitive, order number too", async () => {
    const g = await insertUser(db, { isAnonymous: true });
    const o = await place(g.id, 1, { contactEmail: "Guest@Example.com" });
    const ok = await lookupGuestOrder(asDb(db), { orderNumber: o.orderNumber, email: "GUEST@example.COM" });
    expect(ok.id).toBe(o.orderId);
    const lower = await lookupGuestOrder(asDb(db), { orderNumber: o.orderNumber.toLowerCase(), email: "guest@example.com" });
    expect(lower.id).toBe(o.orderId);
    expect(ok.customerCanCancel).toBe(false);
    expect(ok.viewerIsAdmin).toBe(false);
  });

  it("wrong email, wrong number, or malformed input all fail with the same generic NotFound", async () => {
    const g = await insertUser(db, { isAnonymous: true });
    const o = await place(g.id, 1, { contactEmail: "guest@example.com" });
    const cases = [
      { orderNumber: o.orderNumber, email: "someone@else.com" },
      { orderNumber: "PB-999999", email: "guest@example.com" },
      { orderNumber: o.orderNumber, email: "not-an-email" },
      { orderNumber: "", email: "guest@example.com" },
      { orderNumber: o.orderNumber, email: "" },
    ];
    const messages = new Set<string>();
    for (const c of cases) {
      const e = await rejection(lookupGuestOrder(asDb(db), c));
      expect(e).toBeInstanceOf(NotFoundError);
      messages.add(e.message);
    }
    expect(messages.size).toBe(1);
  });

  it("an email-only or number-only guess (wildcards) does not match", async () => {
    const g = await insertUser(db, { isAnonymous: true });
    const o = await place(g.id, 1, { contactEmail: "guest@example.com" });
    for (const orderNumber of ["PB-%", "%", "PB-_____1"]) {
      expect(await rejection(lookupGuestOrder(asDb(db), { orderNumber, email: "guest@example.com" }))).toBeInstanceOf(NotFoundError);
    }
    expect(o.orderNumber).toBe("PB-000001");
  });
});

describe("trackOrderByNumber (public tracking)", () => {
  it("finds an order by number alone (case-insensitive) and returns no contact or shipping details", async () => {
    const g = await insertUser(db, { isAnonymous: true });
    const o = await place(g.id, 2, { contactEmail: "guest@example.com" });
    const t = await trackOrderByNumber(asDb(db), { orderNumber: ` ${o.orderNumber.toLowerCase()} ` });
    expect(t.orderNumber).toBe(o.orderNumber);
    expect(t.status).toBe("pending");
    expect(t.items).toHaveLength(1);
    expect(t.history.length).toBeGreaterThan(0);
    expect(Object.keys(t).sort()).toEqual(
      [
        "courier",
        "createdAt",
        "discountCents",
        "history",
        "itemCount",
        "items",
        "orderNumber",
        "paymentMethod",
        "paymentStatus",
        "shippedAt",
        "shippingFeeCents",
        "status",
        "subtotalCents",
        "totalCents",
        "trackingNumber",
      ].sort(),
    );
    expect(t).toMatchObject({ courier: null, trackingNumber: null, shippedAt: null });
    expect(JSON.stringify(t)).not.toContain("guest@example.com");
  });

  it("unknown, wildcard, or malformed numbers fail with the same NotFound", async () => {
    const g = await insertUser(db, { isAnonymous: true });
    await place(g.id);
    const messages = new Set<string>();
    for (const orderNumber of ["PB-999999", "PB-%", "%", "", "x".repeat(60)]) {
      const e = await rejection(trackOrderByNumber(asDb(db), { orderNumber }));
      expect(e).toBeInstanceOf(NotFoundError);
      messages.add(e.message);
    }
    expect(messages.size).toBe(1);
  });
});

describe("listOrders admin (ORD-14)", () => {
  async function seed() {
    const adm = await insertUser(db, { role: "admin" });
    const c1 = await insertUser(db);
    const c2 = await insertUser(db);
    const o1 = await insertOrder(db, c1.id, { contactEmail: "alice@example.com", shippingName: "Alice Smith", status: "pending" });
    const o2 = await insertOrder(db, c2.id, {
      contactEmail: "bob@example.com",
      shippingName: "Bob Jones",
      status: "processing",
      paymentStatus: "paid",
      createdAt: new Date("2024-03-10T12:00:00Z"),
    });
    const o3 = await insertOrder(db, c2.id, {
      contactEmail: "bob@example.com",
      shippingName: "Bob Jones",
      status: "cancelled",
      createdAt: new Date("2024-03-12T15:59:59Z"), // 23:59:59 Manila on 03-12
    });
    return { adm, o1, o2, o3 };
  }

  it("is admin-only (customer, inactive admin, system-like rejected)", async () => {
    const c = await insertUser(db);
    const inactive = await insertUser(db, { role: "admin", status: "inactive" });
    expect(await rejection(listOrders(asDb(db), { id: c.id, role: "customer" }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(listOrders(asDb(db), { id: inactive.id, role: "admin", status: "inactive" }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getOrderStats(asDb(db), { id: c.id, role: "customer" }))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getOrderStats(asDb(db), { id: inactive.id, role: "admin", status: "inactive" }))).toBeInstanceOf(ForbiddenError);
  });

  it("lists everything with no filters, including contact + shipping name", async () => {
    const { adm } = await seed();
    const r = await listOrders(asDb(db), adminViewer(adm.id));
    expect(r.total).toBe(3);
    expect(r.pageSize).toBe(ADMIN_ORDERS_PAGE_SIZE);
    expect(r.items.map((o) => o.contactEmail).sort()).toEqual(["alice@example.com", "bob@example.com", "bob@example.com"]);
    expect(r.items[0]).toHaveProperty("shippingName");
  });

  it("filters by status, payment status, and combinations", async () => {
    const { adm, o2 } = await seed();
    const v = adminViewer(adm.id);
    expect((await listOrders(asDb(db), v, { status: "processing" })).items.map((o) => o.id)).toEqual([o2.id]);
    expect((await listOrders(asDb(db), v, { paymentStatus: "paid" })).total).toBe(1);
    expect((await listOrders(asDb(db), v, { status: "pending", paymentStatus: "paid" })).total).toBe(0);
  });

  it("searches order number, email and name case-insensitively and escapes wildcards", async () => {
    const { adm, o1 } = await seed();
    const v = adminViewer(adm.id);
    expect((await listOrders(asDb(db), v, { q: "ALICE" })).items.map((o) => o.id)).toEqual([o1.id]);
    expect((await listOrders(asDb(db), v, { q: "jones" })).total).toBe(2);
    expect((await listOrders(asDb(db), v, { q: o1.orderNumber.toLowerCase() })).items.map((o) => o.id)).toContain(o1.id);
    expect((await listOrders(asDb(db), v, { q: "%" })).total).toBe(0);
    expect((await listOrders(asDb(db), v, { q: "_" })).total).toBe(0);
  });

  it("date range is inclusive of both days (Asia/Manila)", async () => {
    const { adm, o2, o3 } = await seed();
    const v = adminViewer(adm.id);
    const r = await listOrders(asDb(db), v, { from: "2024-03-10", to: "2024-03-12" });
    expect(r.items.map((o) => o.id).sort()).toEqual([o2.id, o3.id].sort());
    expect((await listOrders(asDb(db), v, { from: "2024-03-11", to: "2024-03-11" })).total).toBe(0);
    expect((await listOrders(asDb(db), v, { to: "2024-03-10" })).items.map((o) => o.id)).toEqual([o2.id]);
  });

  it("date boundaries are Manila midnights (UTC+8): 15:59:59Z in, 16:00:00Z out / next day", async () => {
    const adm = await insertUser(db, { role: "admin" });
    const c = await insertUser(db);
    const at = (iso: string) => insertOrder(db, c.id, { createdAt: new Date(iso) });
    const lastIn = await at("2024-03-12T15:59:59Z"); // Manila 03-12 23:59:59
    const nextDay = await at("2024-03-12T16:00:00Z"); // Manila 03-13 00:00:00
    const prevDayEnd = await at("2024-03-09T16:00:00Z"); // Manila 03-10 00:00:00
    const beforeFrom = await at("2024-03-09T15:59:59Z"); // Manila 03-09 23:59:59
    const v = adminViewer(adm.id);
    const ids = async (f: { from?: string; to?: string }) =>
      (await listOrders(asDb(db), v, f)).items.map((o) => o.id).sort();

    expect(await ids({ from: "2024-03-10", to: "2024-03-12" })).toEqual([lastIn.id, prevDayEnd.id].sort());
    expect(await ids({ to: "2024-03-12" })).toContain(lastIn.id);
    expect(await ids({ to: "2024-03-12" })).not.toContain(nextDay.id);
    expect(await ids({ from: "2024-03-10", to: "2024-03-10" })).toEqual([prevDayEnd.id]);
    expect(await ids({ from: "2024-03-10" })).not.toContain(beforeFrom.id);
    expect(await ids({ from: "2024-03-13", to: "2024-03-13" })).toEqual([nextDay.id]);
  });

  it("invalid filters are rejected by validation; a junk page falls back to 1", async () => {
    const { adm } = await seed();
    const v = adminViewer(adm.id);
    await expect(listOrders(asDb(db), v, { status: "bogus" as never })).rejects.toThrow();
    await expect(listOrders(asDb(db), v, { from: "yesterday" })).rejects.toThrow();
    expect((await listOrders(asDb(db), v, { page: "abc" as never })).page).toBe(1);
  });

  it("paginates", async () => {
    const adm = await insertUser(db, { role: "admin" });
    const c = await insertUser(db);
    for (let i = 0; i < ADMIN_ORDERS_PAGE_SIZE + 3; i++) await insertOrder(db, c.id);
    const v = adminViewer(adm.id);
    const p1 = await listOrders(asDb(db), v, { page: 1 });
    const p2 = await listOrders(asDb(db), v, { page: 2 });
    expect(p1.items).toHaveLength(ADMIN_ORDERS_PAGE_SIZE);
    expect(p2.items).toHaveLength(3);
    expect(p1.totalPages).toBe(2);
    expect(new Set([...p1.items, ...p2.items].map((o) => o.id)).size).toBe(ADMIN_ORDERS_PAGE_SIZE + 3);
  });
});

describe("getOrderStats (ORD-14)", () => {
  it("is all zeros when there are no orders", async () => {
    const adm = await insertUser(db, { role: "admin" });
    const s = await getOrderStats(asDb(db), adminViewer(adm.id));
    expect(s).toEqual({
      countsByStatus: { pending: 0, processing: 0, shipped: 0, delivered: 0, cancelled: 0 },
      totalOrders: 0,
      revenueCents: 0,
      ordersToday: 0,
      ordersThisWeek: 0,
    });
  });

  it("counts by status; revenue sums only PAID orders; today/week exclude old orders", async () => {
    const adm = await insertUser(db, { role: "admin" });
    const c = await insertUser(db);
    const money = (n: string) => ({ subtotal: n, totalAmount: n });
    await insertOrder(db, c.id, { status: "pending", ...money("10.00") });
    await insertOrder(db, c.id, { status: "processing", paymentStatus: "paid", ...money("25.50") });
    await insertOrder(db, c.id, { status: "delivered", paymentStatus: "paid", ...money("100.25") });
    await insertOrder(db, c.id, { status: "cancelled", paymentStatus: "refunded", ...money("40.00") });
    await insertOrder(db, c.id, {
      status: "delivered",
      paymentStatus: "paid",
      createdAt: new Date("2020-01-01T00:00:00Z"),
      ...money("1.00"),
    });
    const s = await getOrderStats(asDb(db), adminViewer(adm.id));
    expect(s.countsByStatus).toEqual({ pending: 1, processing: 1, shipped: 0, delivered: 2, cancelled: 1 });
    expect(s.totalOrders).toBe(5);
    expect(s.revenueCents).toBe(2550 + 10025 + 100); // paid only, includes the old paid one
    expect(s.ordersToday).toBe(4);
    expect(s.ordersThisWeek).toBe(4);
  });
});
