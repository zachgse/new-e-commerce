import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { adminAssistantActions, adminAuditLogs, categories, orderItems, orders, products, users } from "@/lib/db/schema";
import {
  dbError,
  insertCategory,
  insertOrder,
  insertProduct,
  insertUser,
  truncateAll,
  type TestDb,
} from "../helpers/db";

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

const FK = /foreign key|23503/i;
const ZERO = "00000000-0000-0000-0000-000000000000";

describe("products constraints (PROD-06, PROD-07)", () => {
  it("accepts a valid product with defaults", async () => {
    const p = await insertProduct(db, { stock: 0, amount: "0" });
    expect(p.status).toBe("active");
    expect(p.amount).toBe("0.00");
  });

  it("rejects negative stock", async () => {
    expect(await dbError(insertProduct(db, { stock: -1 }))).toMatch(
      /products_stock_check/,
    );
  });

  it("rejects negative amount", async () => {
    expect(await dbError(insertProduct(db, { amount: "-0.01" }))).toMatch(
      /products_amount_check/,
    );
  });

  it("rejects decrementing stock below zero (INV-05)", async () => {
    const p = await insertProduct(db, { stock: 1 });
    const err = await dbError(
      db
        .update(products)
        .set({ stock: sql`${products.stock} - 2` })
        .where(eq(products.id, p.id)),
    );
    expect(err).toMatch(/products_stock_check/);
  });

  it("rejects invalid status", async () => {
    expect(await dbError(insertProduct(db, { status: "deleted" }))).toMatch(
      /products_status_check/,
    );
  });

  it.each(["active", "inactive", "archived"])("accepts status %s", async (status) => {
    await insertProduct(db, { status });
  });

  it("rejects duplicate slug", async () => {
    await insertProduct(db, { slug: "dup" });
    expect(await dbError(insertProduct(db, { slug: "dup" }))).toMatch(
      /products_slug_unique|23505/,
    );
  });

  it("rejects blank name", async () => {
    expect(await dbError(insertProduct(db, { name: "   " }))).toMatch(
      /products_name_check/,
    );
  });
});

describe("users constraints (USER-02)", () => {
  it("defaults to customer/active", async () => {
    const u = await insertUser(db);
    expect(u.role).toBe("customer");
    expect(u.status).toBe("active");
  });

  it("rejects duplicate email", async () => {
    await insertUser(db, { email: "a@example.com" });
    expect(await dbError(insertUser(db, { email: "a@example.com" }))).toMatch(
      /users_email_unique|23505/,
    );
  });

  it("rejects uppercase email so case-variant duplicates are impossible", async () => {
    expect(await dbError(insertUser(db, { email: "A@Example.com" }))).toMatch(
      /users_email_lowercase_check/,
    );
  });

  it("rejects invalid role", async () => {
    expect(await dbError(insertUser(db, { role: "superadmin" }))).toMatch(
      /users_role_check/,
    );
  });

  it("rejects invalid status", async () => {
    expect(await dbError(insertUser(db, { status: "banned" }))).toMatch(
      /users_status_check/,
    );
  });

  it("accepts admin role", async () => {
    expect((await insertUser(db, { role: "admin" })).role).toBe("admin");
  });
});

describe("orders constraints (ORD-02, ORD-05, INV-06, INV-07)", () => {
  it("accepts a valid order with defaults", async () => {
    const u = await insertUser(db);
    const o = await insertOrder(db, u.id);
    expect(o.status).toBe("pending");
    expect(o.paymentStatus).toBe("unpaid");
    expect(o.stockDeducted).toBe(false);
    expect(o.stockRestoredAt).toBeNull();
  });

  it("rejects invalid status / payment_status / payment_method", async () => {
    const u = await insertUser(db);
    expect(await dbError(insertOrder(db, u.id, { status: "paid" }))).toMatch(
      /orders_status_check/,
    );
    expect(
      await dbError(insertOrder(db, u.id, { paymentStatus: "purchased" })),
    ).toMatch(/orders_payment_status_check/);
    expect(
      await dbError(insertOrder(db, u.id, { paymentMethod: "paypal" })),
    ).toMatch(/orders_payment_method_check/);
  });

  it.each(["unpaid", "paid", "failed", "refunded", "partially_refunded"])(
    "accepts payment_status %s",
    async (ps) => {
      const u = await insertUser(db);
      await insertOrder(db, u.id, { paymentStatus: ps });
    },
  );

  it("rejects total != subtotal + shipping - discount", async () => {
    const u = await insertUser(db);
    expect(
      await dbError(insertOrder(db, u.id, { totalAmount: "11.00" })),
    ).toMatch(/orders_total_check/);
  });

  it("accepts a consistent total with shipping and discount", async () => {
    const u = await insertUser(db);
    const o = await insertOrder(db, u.id, {
      subtotal: "100.00",
      shippingFee: "5.50",
      discountAmount: "10.25",
      totalAmount: "95.25",
    });
    expect(o.totalAmount).toBe("95.25");
  });

  it("rejects negative money fields", async () => {
    const u = await insertUser(db);
    expect(
      await dbError(
        insertOrder(db, u.id, { shippingFee: "-1.00", totalAmount: "9.00" }),
      ),
    ).toMatch(/orders_money_nonneg_check/);
    expect(
      await dbError(
        insertOrder(db, u.id, { subtotal: "-10.00", totalAmount: "-10.00" }),
      ),
    ).toMatch(/orders_money_nonneg_check/);
    expect(
      await dbError(
        insertOrder(db, u.id, { discountAmount: "-1.00", totalAmount: "11.00" }),
      ),
    ).toMatch(/orders_money_nonneg_check/);
  });

  it("rejects duplicate (user_id, idempotency_key), allows same key for another user", async () => {
    const a = await insertUser(db);
    const b = await insertUser(db);
    await insertOrder(db, a.id, { idempotencyKey: "k1" });
    expect(
      await dbError(insertOrder(db, a.id, { idempotencyKey: "k1" })),
    ).toMatch(/orders_user_idempotency_unique|23505/);
    await insertOrder(db, b.id, { idempotencyKey: "k1" });
  });

  it("allows many orders with a null idempotency key", async () => {
    const a = await insertUser(db);
    await insertOrder(db, a.id);
    await insertOrder(db, a.id);
  });

  it("rejects duplicate maya_checkout_id", async () => {
    const a = await insertUser(db);
    await insertOrder(db, a.id, { mayaCheckoutId: "co_1" });
    expect(
      await dbError(insertOrder(db, a.id, { mayaCheckoutId: "co_1" })),
    ).toMatch(/orders_maya_checkout_id_unique|23505/);
  });

  it("allows many orders without a maya_checkout_id (null) and a nullable checkout url", async () => {
    const a = await insertUser(db);
    await insertOrder(db, a.id, { mayaCheckoutId: null });
    await insertOrder(db, a.id, { mayaCheckoutId: null, mayaCheckoutUrl: "https://pay.example/x" });
  });

  it("accepts maya and cod payment methods and rejects the retired stripe method", async () => {
    const u = await insertUser(db);
    await insertOrder(db, u.id, { paymentMethod: "maya" });
    await insertOrder(db, u.id, { paymentMethod: "cod" });
    expect(await dbError(insertOrder(db, u.id, { paymentMethod: "stripe" }))).toMatch(
      /orders_payment_method_check/,
    );
  });

  it("rejects stock_restored_at without stock_deducted (INV-06/07)", async () => {
    const u = await insertUser(db);
    expect(
      await dbError(
        insertOrder(db, u.id, { stockDeducted: false, stockRestoredAt: new Date() }),
      ),
    ).toMatch(/orders_stock_restore_check/);
    const o = await insertOrder(db, u.id, { stockDeducted: true });
    await db
      .update(orders)
      .set({ stockRestoredAt: new Date() })
      .where(eq(orders.id, o.id));
  });

  it("rejects an order for a missing user", async () => {
    expect(await dbError(insertOrder(db, ZERO))).toMatch(FK);
  });

  it("auto-generates sequential PB-000001 order numbers (ORD-02)", async () => {
    const u = await insertUser(db);
    const o1 = await insertOrder(db, u.id);
    const o2 = await insertOrder(db, u.id);
    const o3 = await insertOrder(db, u.id);
    expect(o1.orderNumber).toBe("PB-000001");
    expect(o2.orderNumber).toBe("PB-000002");
    expect(o3.orderNumber).toBe("PB-000003");
  });

  it("rejects a manually duplicated order_number (ORD-02)", async () => {
    const u = await insertUser(db);
    const o1 = await insertOrder(db, u.id);
    expect(
      await dbError(insertOrder(db, u.id, { orderNumber: o1.orderNumber })),
    ).toMatch(/orders_order_number_unique|23505/);
  });

  it("order numbers stay unique under concurrent inserts (ORD-02)", async () => {
    const u = await insertUser(db);
    const rows = await Promise.all(
      Array.from({ length: 10 }, () => insertOrder(db, u.id)),
    );
    expect(new Set(rows.map((r) => r.orderNumber)).size).toBe(10);
    for (const r of rows) expect(r.orderNumber).toMatch(/^PB-\d{6,}$/);
  });
});

describe("order_items constraints (ORD-05)", () => {
  async function setup() {
    const u = await insertUser(db);
    const p = await insertProduct(db);
    const o = await insertOrder(db, u.id);
    return { p, o };
  }
  const item = (
    o: { id: string },
    p: { id: string },
    over: Partial<typeof orderItems.$inferInsert> = {},
  ) => ({
    orderId: o.id,
    productId: p.id,
    productName: "Widget",
    unitPrice: "10.00",
    quantity: 2,
    lineTotal: "20.00",
    ...over,
  });

  it("accepts a valid item", async () => {
    const { o, p } = await setup();
    await db.insert(orderItems).values(item(o, p));
  });

  it("rejects quantity 0 and negative", async () => {
    const { o, p } = await setup();
    expect(
      await dbError(
        db.insert(orderItems).values(item(o, p, { quantity: 0, lineTotal: "0.00" })),
      ),
    ).toMatch(/order_items_quantity_check/);
    expect(
      await dbError(
        db.insert(orderItems).values(item(o, p, { quantity: -1, lineTotal: "-10.00" })),
      ),
    ).toMatch(/order_items_(quantity|line_total)_check/);
  });

  it("rejects line_total != unit_price * quantity", async () => {
    const { o, p } = await setup();
    expect(
      await dbError(
        db.insert(orderItems).values(item(o, p, { lineTotal: "19.99" })),
      ),
    ).toMatch(/order_items_line_total_match_check/);
  });

  it("rejects negative unit_price", async () => {
    const { o, p } = await setup();
    expect(
      await dbError(
        db
          .insert(orderItems)
          .values(item(o, p, { unitPrice: "-10.00", lineTotal: "-20.00" })),
      ),
    ).toMatch(/order_items_(unit_price|line_total)_check/);
  });

  it("rejects items for a missing order or product", async () => {
    const { o, p } = await setup();
    expect(
      await dbError(db.insert(orderItems).values(item({ id: ZERO }, p))),
    ).toMatch(FK);
    expect(
      await dbError(db.insert(orderItems).values(item(o, { id: ZERO }))),
    ).toMatch(FK);
  });
});

describe("history retention (ORD-05: archive, never delete)", () => {
  async function withItem() {
    const u = await insertUser(db);
    const p = await insertProduct(db);
    const o = await insertOrder(db, u.id);
    await db.insert(orderItems).values({
      orderId: o.id,
      productId: p.id,
      productName: "Widget",
      unitPrice: "10.00",
      quantity: 1,
      lineTotal: "10.00",
    });
    return { u, p, o };
  }

  it("rejects deleting a product referenced by order_items", async () => {
    const { p } = await withItem();
    expect(
      await dbError(db.delete(products).where(eq(products.id, p.id))),
    ).toMatch(FK);
  });

  it("rejects deleting an order referenced by order_items", async () => {
    const { o } = await withItem();
    expect(
      await dbError(db.delete(orders).where(eq(orders.id, o.id))),
    ).toMatch(FK);
  });

  it("rejects deleting a user who has orders", async () => {
    const { u } = await withItem();
    expect(
      await dbError(db.delete(users).where(eq(users.id, u.id))),
    ).toMatch(FK);
  });
});

describe("categories constraints (CAT-02, CAT-04, CAT-05, CAT-09)", () => {
  it("defaults to active", async () => {
    const c = await insertCategory(db);
    expect(c.status).toBe("active");
  });

  it("CAT-02: rejects a duplicate name that differs only in case", async () => {
    await insertCategory(db, { name: "Snacks", slug: "snacks" });
    expect(await dbError(insertCategory(db, { name: "sNaCkS", slug: "other" }))).toMatch(
      /categories_name_lower_unique|23505/,
    );
  });

  it("CAT-02: rejects a duplicate slug", async () => {
    await insertCategory(db, { name: "A", slug: "dup" });
    expect(await dbError(insertCategory(db, { name: "B", slug: "dup" }))).toMatch(
      /categories_slug_unique|23505/,
    );
  });

  it("CAT-02: rejects a blank name", async () => {
    expect(await dbError(insertCategory(db, { name: "   " }))).toMatch(/categories_name_check/);
    expect(await dbError(insertCategory(db, { name: "" }))).toMatch(/categories_name_check/);
  });

  it("CAT-04: rejects an invalid status", async () => {
    expect(await dbError(insertCategory(db, { status: "deleted" }))).toMatch(
      /categories_status_check/,
    );
  });

  it.each(["active", "inactive", "archived"])("CAT-04: accepts status %s", async (status) => {
    await insertCategory(db, { status });
  });

  it("CAT-09: rejects a product with an unknown category_id", async () => {
    expect(await dbError(insertProduct(db, { categoryId: ZERO }))).toMatch(FK);
  });

  it("CAT-09: rejects a product without a category_id", async () => {
    expect(
      await dbError(
        db.execute(
          sql`insert into products (slug, name, amount, stock) values ('nocat', 'x', '1.00', 1)`,
        ),
      ),
    ).toMatch(/null value|not-null|23502/i);
  });

  it("CAT-05: deleting a category that is in use is rejected (RESTRICT)", async () => {
    const p = await insertProduct(db);
    expect(await dbError(db.delete(categories).where(eq(categories.id, p.categoryId)))).toMatch(FK);
    expect(await db.select().from(categories)).toHaveLength(1);
  });

  it("an unused category can be deleted at the database level", async () => {
    const c = await insertCategory(db);
    await db.delete(categories).where(eq(categories.id, c.id));
    expect(await db.select().from(categories)).toHaveLength(0);
  });
});

describe("admin_assistant_actions constraints (AI-08, AI-09, AI-13, AI-15)", () => {
  const row = { rowId: "r1", entity: "product", entityId: null, label: "x", changes: {}, expected: {} };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...row, rowId: `r${i}` }));
  const make = async (over: Record<string, unknown> = {}) => {
    const u = await insertUser(db, { role: "admin" });
    return db
      .insert(adminAssistantActions)
      .values({
        adminId: u.id,
        kind: "create_product",
        requestText: "do it",
        summary: "s",
        rows: [row],
        expiresAt: new Date(Date.now() + 600_000),
        ...over,
      } as typeof adminAssistantActions.$inferInsert)
      .returning();
  };

  it("accepts a valid proposal with defaults", async () => {
    const [a] = await make();
    expect(a.status).toBe("proposed");
    expect(a.results).toBeNull();
  });

  it("rejects rows that are not an array", async () => {
    expect(await dbError(make({ rows: { a: 1 } }))).toMatch(/admin_assistant_actions_rows_check/);
  });

  it("rejects 0 rows and 51 rows, accepts 50", async () => {
    expect(await dbError(make({ rows: [] }))).toMatch(/admin_assistant_actions_rows_check/);
    expect(await dbError(make({ rows: many(51) }))).toMatch(/admin_assistant_actions_rows_check/);
    await make({ rows: many(50) });
  });

  it("rejects an invalid status or kind", async () => {
    expect(await dbError(make({ status: "done" }))).toMatch(/admin_assistant_actions_status_check/);
    expect(await dbError(make({ kind: "delete_product" }))).toMatch(/admin_assistant_actions_kind_check/);
  });

  it("rejects request_text over 1000 chars, accepts exactly 1000", async () => {
    expect(await dbError(make({ requestText: "a".repeat(1001) }))).toMatch(
      /admin_assistant_actions_request_text_check/,
    );
    await make({ requestText: "a".repeat(1000) });
  });

  it("rejects completed without completed_at and executing without confirmed_at", async () => {
    const now = new Date();
    expect(await dbError(make({ status: "completed", confirmedAt: now }))).toMatch(
      /admin_assistant_actions_completed_check/,
    );
    expect(await dbError(make({ status: "executing" }))).toMatch(
      /admin_assistant_actions_confirmed_check/,
    );
    await make({ status: "completed", confirmedAt: now, completedAt: now });
  });

  it("rejects completed_at on a non-completed action", async () => {
    expect(await dbError(make({ completedAt: new Date() }))).toMatch(
      /admin_assistant_actions_completed_check/,
    );
  });

  it("rejects deleting a user referenced by an action", async () => {
    const [a] = await make();
    expect(await dbError(db.delete(users).where(eq(users.id, a.adminId)))).toMatch(FK);
  });
});

describe("admin_audit_logs constraints (AUDIT-01..06)", () => {
  const make = async (over: Record<string, unknown> = {}) => {
    const u = await insertUser(db, { role: "admin" });
    return db
      .insert(adminAuditLogs)
      .values({
        actorId: u.id,
        actorEmail: u.email,
        action: "product.update",
        entityType: "product",
        entityId: ZERO,
        ...over,
      } as typeof adminAuditLogs.$inferInsert)
      .returning();
  };
  const makeProposal = async () => {
    const u = await insertUser(db, { role: "admin" });
    const [a] = await db
      .insert(adminAssistantActions)
      .values({
        adminId: u.id,
        kind: "create_product",
        requestText: "x",
        summary: "s",
        rows: [{ rowId: "r1", entity: "product", entityId: null, label: "x", changes: {}, expected: {} }],
        expiresAt: new Date(Date.now() + 600_000),
      })
      .returning();
    return a;
  };

  it("accepts a valid entry with defaults", async () => {
    const [l] = await make({ changes: { name: { from: "a", to: "b" } }, metadata: { k: 1 } });
    expect(l.source).toBe("form");
    expect(l.entityLabel).toBe("");
    expect(l.proposalId).toBeNull();
    expect(l.createdAt).toBeInstanceOf(Date);
    const [n] = await make();
    expect(n.changes).toBeNull();
    expect(n.metadata).toBeNull();
  });

  it("rejects an invalid action, entity type or source", async () => {
    expect(await dbError(make({ action: "product.delete" }))).toMatch(/admin_audit_logs_action_check/);
    expect(await dbError(make({ entityType: "payment" }))).toMatch(/admin_audit_logs_entity_type_check/);
    expect(await dbError(make({ source: "api" }))).toMatch(/admin_audit_logs_source_check/);
  });

  it("requires proposal_id exactly when source is assistant", async () => {
    expect(await dbError(make({ source: "assistant" }))).toMatch(/admin_audit_logs_proposal_check/);
    const p = await makeProposal();
    expect(await dbError(make({ source: "form", proposalId: p.id }))).toMatch(
      /admin_audit_logs_proposal_check/,
    );
    const [l] = await make({ source: "assistant", proposalId: p.id });
    expect(l.proposalId).toBe(p.id);
  });

  it("rejects changes or metadata that are not JSON objects", async () => {
    expect(await dbError(make({ changes: [1] }))).toMatch(/admin_audit_logs_changes_check/);
    expect(await dbError(make({ changes: "x" }))).toMatch(/admin_audit_logs_changes_check/);
    expect(await dbError(make({ metadata: [] }))).toMatch(/admin_audit_logs_metadata_check/);
    expect(await dbError(make({ metadata: 5 }))).toMatch(/admin_audit_logs_metadata_check/);
  });

  it("rejects deleting the actor or the referenced proposal", async () => {
    const p = await makeProposal();
    const [l] = await make({ source: "assistant", proposalId: p.id });
    expect(await dbError(db.delete(users).where(eq(users.id, l.actorId)))).toMatch(FK);
    expect(await dbError(db.delete(adminAssistantActions).where(eq(adminAssistantActions.id, p.id)))).toMatch(FK);
  });
});

describe("orders shipment tracking constraint (D16)", () => {
  it("rejects a courier without a tracking number and the reverse", async () => {
    const u = await insertUser(db);
    expect(await dbError(insertOrder(db, u.id, { courier: "jnt_express" }))).toMatch(/orders_tracking_check/);
    expect(await dbError(insertOrder(db, u.id, { trackingNumber: "JT1234567890" }))).toMatch(/orders_tracking_check/);
    const o = await insertOrder(db, u.id, { courier: "jnt_express", trackingNumber: "JT1234567890", shippedAt: new Date() });
    expect(await dbError(db.update(orders).set({ trackingNumber: null }).where(eq(orders.id, o.id)))).toMatch(
      /orders_tracking_check/,
    );
  });

  it("accepts both null (older shipped orders) and both set", async () => {
    const u = await insertUser(db);
    const a = await insertOrder(db, u.id, { status: "shipped" });
    expect(a).toMatchObject({ courier: null, trackingNumber: null });
    const b = await insertOrder(db, u.id, { courier: "jnt_express", trackingNumber: "JT1234567890" });
    expect(b.trackingNumber).toBe("JT1234567890");
  });
});
