// NOTE on concurrency: createTestDb() is PGlite with ONE connection, so
// "parallel" calls are serialized by the driver. The parallel tests prove the
// idempotency/stock logic under interleaved awaits, but they cannot prove the
// row-lock behaviour of real Postgres (FOR UPDATE, ON CONFLICT races).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { products } from "@/lib/db/schema";
import { createOrder } from "@/features/orders/services/order-service";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import {
  asDb,
  counts,
  getOrder,
  historyOf,
  itemsOf,
  orderInput,
  rejection,
  stockOf,
} from "../helpers/orders";

let db: TestDb;
let close: () => Promise<void>;
const cfg = { shippingFeeCents: 0 };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
});

const place = (
  u: { id: string; status: string },
  input: ReturnType<typeof orderInput>,
  c = cfg,
) => createOrder(asDb(db), u, input, c);

const NOTHING = { orders: 0, items: 0, history: 0 };

describe("createOrder totals (ORD-04, ORD-05, ORD-13)", () => {
  it("computes subtotal/total in cents from DB prices, with shipping fee", async () => {
    const u = await insertUser(db);
    const a = await insertProduct(db, { amount: "19.99", stock: 10 });
    const b = await insertProduct(db, { amount: "0.10", stock: 10 });
    const r = await place(
      u,
      orderInput([
        { productId: a.id, quantity: 3 },
        { productId: b.id, quantity: 7 },
      ]),
      { shippingFeeCents: 250 },
    );
    // 3*19.99 = 59.97 ; 7*0.10 = 0.70 ; subtotal 60.67 ; +2.50 shipping
    expect(r.totalCents).toBe(6317);
    const o = await getOrder(db, r.orderId);
    expect(o.subtotal).toBe("60.67");
    expect(o.shippingFee).toBe("2.50");
    expect(o.discountAmount).toBe("0.00");
    expect(o.totalAmount).toBe("63.17");
    const items = await itemsOf(db, r.orderId);
    expect(items.map((i) => i.lineTotal).sort()).toEqual(["0.70", "59.97"]);
  });

  it("ignores client-sent price/total fields (ORD-13)", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { amount: "50.00", stock: 5 });
    const input = orderInput([{ productId: p.id, quantity: 2 }], {
      total: 1,
      subtotal: 1,
      shippingFee: 0,
      discountAmount: 999,
    });
    (input.items[0] as Record<string, unknown>).price = 0.01;
    (input.items[0] as Record<string, unknown>).unitPrice = "0.01";
    const r = await place(u, input);
    expect(r.totalCents).toBe(10000);
    const o = await getOrder(db, r.orderId);
    expect(o.subtotal).toBe("100.00");
    expect(o.discountAmount).toBe("0.00");
    expect((await itemsOf(db, r.orderId))[0].unitPrice).toBe("50.00");
  });

  it("rejects an invalid server shipping config", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db);
    const input = () => orderInput([{ productId: p.id, quantity: 1 }]);
    await expect(place(u, input(), { shippingFeeCents: -1 })).rejects.toThrow();
    await expect(place(u, input(), { shippingFeeCents: 1.5 })).rejects.toThrow();
    expect(await counts(db)).toEqual(NOTHING);
  });

  it("merges duplicate lines into one item", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { amount: "10.00", stock: 10 });
    const r = await place(
      u,
      orderInput([
        { productId: p.id, quantity: 2 },
        { productId: p.id, quantity: 3 },
      ]),
    );
    const items = await itemsOf(db, r.orderId);
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(5);
    expect(items[0].lineTotal).toBe("50.00");
    expect(await stockOf(db, p.id)).toBe(5);
  });

  it("rejects duplicate lines whose merged quantity exceeds 99", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 500 });
    const e = await rejection(
      place(
        u,
        orderInput([
          { productId: p.id, quantity: 60 },
          { productId: p.id, quantity: 60 },
        ]),
      ),
    );
    expect(e).toBeInstanceOf(ValidationError);
    expect(await stockOf(db, p.id)).toBe(500);
  });
});

describe("createOrder snapshots (ORD-06)", () => {
  it("keeps name/image/unit price after the product is renamed and repriced", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, {
      name: "Old Name",
      image: "/img/old.png",
      amount: "12.34",
      stock: 5,
    });
    const r = await place(u, orderInput([{ productId: p.id, quantity: 2 }]));
    await db
      .update(products)
      .set({ name: "New Name", image: "/img/new.png", amount: "99.99" })
      .where(eq(products.id, p.id));
    const [item] = await itemsOf(db, r.orderId);
    expect(item.productName).toBe("Old Name");
    expect(item.productImage).toBe("/img/old.png");
    expect(item.unitPrice).toBe("12.34");
    expect(item.lineTotal).toBe("24.68");
    expect((await getOrder(db, r.orderId)).totalAmount).toBe("24.68");
  });
});

describe("createOrder state and records (ORD-01..03, INV-02, INV-03)", () => {
  it("creates a pending/unpaid order with stock_deducted, history, order number, normalized email", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const r = await place(
      u,
      orderInput([{ productId: p.id, quantity: 2 }], { notes: "  leave at gate  " }),
    );
    expect(r.orderNumber).toMatch(/^PB-\d{6,}$/);
    expect(r.orderNumber).toBe("PB-000001");
    expect(r.paymentMethod).toBe("maya");
    const o = await getOrder(db, r.orderId);
    expect(o.userId).toBe(u.id);
    expect(o.status).toBe("pending");
    expect(o.paymentStatus).toBe("unpaid");
    expect(o.stockDeducted).toBe(true);
    expect(o.stockRestoredAt).toBeNull();
    expect(o.contactEmail).toBe("juan@example.com");
    expect(o.notes).toBe("leave at gate");
    expect(await stockOf(db, p.id)).toBe(3);
    const h = await historyOf(db, r.orderId);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ status: "pending", changedBy: u.id });
  });

  it("order numbers increment per order", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const a = await place(u, orderInput([{ productId: p.id, quantity: 1 }]));
    const b = await place(u, orderInput([{ productId: p.id, quantity: 1 }]));
    expect(a.orderNumber).toBe("PB-000001");
    expect(b.orderNumber).toBe("PB-000002");
  });

  it("can take the last units exactly (stock goes to 0, not negative)", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 3 });
    await place(u, orderInput([{ productId: p.id, quantity: 3 }]));
    expect(await stockOf(db, p.id)).toBe(0);
  });

  it("rejects a deactivated actor and writes nothing", async () => {
    const u = await insertUser(db, { status: "inactive" });
    const p = await insertProduct(db, { stock: 5 });
    const e = await rejection(place(u, orderInput([{ productId: p.id, quantity: 1 }])));
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(await counts(db)).toEqual(NOTHING);
    expect(await stockOf(db, p.id)).toBe(5);
  });
});

describe("createOrder availability (ORD-07, INV-04, INV-05)", () => {
  it.each(["inactive", "archived"] as const)("rejects a %s product as unavailable", async (status) => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { status, stock: 5 });
    const e = await rejection(place(u, orderInput([{ productId: p.id, quantity: 1 }])));
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors).toEqual({ [`items.${p.id}`]: "unavailable" });
    expect(await stockOf(db, p.id)).toBe(5);
    expect(await counts(db)).toEqual(NOTHING);
  });

  it("rejects an unknown product id as unavailable", async () => {
    const u = await insertUser(db);
    const ghost = "11111111-1111-4111-8111-111111111111";
    const e = await rejection(place(u, orderInput([{ productId: ghost, quantity: 1 }])));
    expect(e.fieldErrors).toEqual({ [`items.${ghost}`]: "unavailable" });
  });

  it("rejects quantity > stock with items.<id> = stock:<n> and no partial writes", async () => {
    const u = await insertUser(db);
    const ok = await insertProduct(db, { stock: 10 });
    const low = await insertProduct(db, { stock: 2 });
    const e = await rejection(
      place(
        u,
        orderInput([
          { productId: ok.id, quantity: 4 },
          { productId: low.id, quantity: 3 },
        ]),
      ),
    );
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors).toEqual({ [`items.${low.id}`]: "stock:2" });
    expect(await counts(db)).toEqual(NOTHING);
    expect(await stockOf(db, ok.id)).toBe(10);
    expect(await stockOf(db, low.id)).toBe(2);
  });

  it("reports every bad line at once", async () => {
    const u = await insertUser(db);
    const a = await insertProduct(db, { stock: 0 });
    const b = await insertProduct(db, { status: "archived", stock: 9 });
    const e = await rejection(
      place(
        u,
        orderInput([
          { productId: a.id, quantity: 1 },
          { productId: b.id, quantity: 1 },
        ]),
      ),
    );
    expect(e.fieldErrors).toEqual({
      [`items.${a.id}`]: "stock:0",
      [`items.${b.id}`]: "unavailable",
    });
  });

  it("sequential orders never drive stock negative; the overflow orders fail", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const results: string[] = [];
    for (let i = 0; i < 4; i++) {
      try {
        await place(u, orderInput([{ productId: p.id, quantity: 2 }]));
        results.push("ok");
      } catch {
        results.push("fail");
      }
    }
    expect(results).toEqual(["ok", "ok", "fail", "fail"]);
    expect(await stockOf(db, p.id)).toBe(1);
  });

  it("concurrent orders against limited stock never oversell (INV-04/05, single-connection PGlite)", async () => {
    const buyers = await Promise.all([1, 2, 3, 4, 5, 6].map(() => insertUser(db)));
    const p = await insertProduct(db, { stock: 3 });
    const settled = await Promise.allSettled(
      buyers.map((u) => place(u, orderInput([{ productId: p.id, quantity: 1 }]))),
    );
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(3);
    expect(await stockOf(db, p.id)).toBe(0);
    expect((await counts(db)).orders).toBe(3);
    for (const s of settled) {
      if (s.status === "rejected") expect(s.reason).toBeInstanceOf(ValidationError);
    }
  });

  it("concurrent multi-line orders in opposite line order: no deadlock, no oversell", async () => {
    const [u1, u2] = await Promise.all([insertUser(db), insertUser(db)]);
    const a = await insertProduct(db, { stock: 1 });
    const b = await insertProduct(db, { stock: 1 });
    const settled = await Promise.allSettled([
      place(
        u1,
        orderInput([
          { productId: a.id, quantity: 1 },
          { productId: b.id, quantity: 1 },
        ]),
      ),
      place(
        u2,
        orderInput([
          { productId: b.id, quantity: 1 },
          { productId: a.id, quantity: 1 },
        ]),
      ),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    expect(await stockOf(db, a.id)).toBe(0);
    expect(await stockOf(db, b.id)).toBe(0);
  });
});

describe("createOrder idempotency (ORD-08)", () => {
  it("same key twice returns the same order and deducts once", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 10 });
    const input = orderInput([{ productId: p.id, quantity: 4 }]);
    const a = await place(u, input);
    const b = await place(u, input);
    expect(b.orderId).toBe(a.orderId);
    expect(b.orderNumber).toBe(a.orderNumber);
    expect(await stockOf(db, p.id)).toBe(6);
    expect(await counts(db)).toEqual({ orders: 1, items: 1, history: 1 });
  });

  it("same key submitted in parallel creates one order and deducts once", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 10 });
    const input = orderInput([{ productId: p.id, quantity: 4 }]);
    const rs = await Promise.all([place(u, input), place(u, input), place(u, input)]);
    expect(new Set(rs.map((r) => r.orderId)).size).toBe(1);
    expect(await stockOf(db, p.id)).toBe(6);
    expect((await counts(db)).orders).toBe(1);
  });

  it("a retry with the same key succeeds even when stock has since run out", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 2 });
    const input = orderInput([{ productId: p.id, quantity: 2 }]);
    const a = await place(u, input);
    expect(await stockOf(db, p.id)).toBe(0);
    const b = await place(u, input);
    expect(b.orderId).toBe(a.orderId);
  });

  it("different users with the same key get separate orders", async () => {
    const [u1, u2] = await Promise.all([insertUser(db), insertUser(db)]);
    const p = await insertProduct(db, { stock: 10 });
    const input = orderInput([{ productId: p.id, quantity: 1 }]);
    const a = await place(u1, input);
    const b = await place(u2, input);
    expect(a.orderId).not.toBe(b.orderId);
    expect(await stockOf(db, p.id)).toBe(8);
  });

  it("a different key creates a second order", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 10 });
    const a = await place(u, orderInput([{ productId: p.id, quantity: 1 }]));
    const b = await place(u, orderInput([{ productId: p.id, quantity: 1 }]));
    expect(a.orderId).not.toBe(b.orderId);
  });
});

describe("createOrder validation (ORD-13)", () => {
  async function invalid(
    over: Record<string, unknown>,
    items?: { productId: string; quantity: number }[],
  ) {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 100 });
    const e = await rejection(
      place(u, orderInput(items ?? [{ productId: p.id, quantity: 1 }], over)),
    );
    expect(e).toBeInstanceOf(ValidationError);
    expect(await stockOf(db, p.id)).toBe(100);
    expect(await counts(db)).toEqual(NOTHING);
    return e;
  }

  it.each([0, -1, 100, 1.5, Number.NaN])("rejects quantity %s", async (q) => {
    const p = await insertProduct(db, { stock: 500 });
    const e = await invalid({}, [{ productId: p.id, quantity: q }]);
    expect(e.fieldErrors).toHaveProperty("items.0.quantity");
  });

  it("accepts quantity 99 at the boundary", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 99 });
    await place(u, orderInput([{ productId: p.id, quantity: 99 }]));
    expect(await stockOf(db, p.id)).toBe(0);
  });

  it("rejects an empty cart", async () => {
    const e = await invalid({}, []);
    expect(e.fieldErrors).toHaveProperty("items");
  });

  it("rejects more than 50 lines", async () => {
    const prods = await Promise.all(
      Array.from({ length: 51 }, () => insertProduct(db, { stock: 5 })),
    );
    const u = await insertUser(db);
    const e = await rejection(
      place(u, orderInput(prods.map((p) => ({ productId: p.id, quantity: 1 })))),
    );
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors).toHaveProperty("items");
    expect(await counts(db)).toEqual(NOTHING);
  });

  it("accepts exactly 50 lines", async () => {
    const prods = await Promise.all(
      Array.from({ length: 50 }, () => insertProduct(db, { stock: 5 })),
    );
    const u = await insertUser(db);
    const r = await place(u, orderInput(prods.map((p) => ({ productId: p.id, quantity: 1 }))));
    expect(await itemsOf(db, r.orderId)).toHaveLength(50);
  });

  it.each(["not-an-email", "", "a@b", `${"x".repeat(250)}@e.com`])(
    "rejects contact email %j",
    async (email) => {
      const e = await invalid({ contactEmail: email });
      expect(e.fieldErrors).toHaveProperty("contactEmail");
    },
  );

  it("rejects a non-uuid product id", async () => {
    const e = await invalid({}, [{ productId: "abc", quantity: 1 }]);
    expect(e.fieldErrors).toHaveProperty("items.0.productId");
  });

  it("rejects a non-uuid idempotency key", async () => {
    const e = await invalid({ idempotencyKey: "same-key" });
    expect(e.fieldErrors).toHaveProperty("idempotencyKey");
  });

  it("rejects notes over 500 chars, accepts exactly 500", async () => {
    const e = await invalid({ notes: "n".repeat(501) });
    expect(e.fieldErrors).toHaveProperty("notes");
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const r = await place(
      u,
      orderInput([{ productId: p.id, quantity: 1 }], { notes: "n".repeat(500) }),
    );
    expect((await getOrder(db, r.orderId)).notes).toHaveLength(500);
  });

  it("stores blank notes as null", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const r = await place(u, orderInput([{ productId: p.id, quantity: 1 }], { notes: "   " }));
    expect((await getOrder(db, r.orderId)).notes).toBeNull();
  });

  it("rejects bad shipping fields and payment method", async () => {
    const e1 = await invalid({ shipping: { name: "A", phone: "abc", address: "short" } });
    expect(e1.fieldErrors).toHaveProperty("shipping.name");
    expect(e1.fieldErrors).toHaveProperty("shipping.phone");
    expect(e1.fieldErrors).toHaveProperty("shipping.address");
    const e2 = await invalid({ paymentMethod: "bitcoin" });
    expect(e2.fieldErrors).toHaveProperty("paymentMethod");
  });
});
