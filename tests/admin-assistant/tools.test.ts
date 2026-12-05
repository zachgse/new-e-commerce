// Admin assistant tools (D14, AI-03..AI-06): arg validation, read-only projection, authorization.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { orderItems } from "@/lib/db/schema";
import {
  ADMIN_FUNCTION_DECLARATIONS,
  ADMIN_TOOLS,
  executeTool,
  findOrdersTool,
  findProductsTool,
  lowStockTool,
  topProductsTool,
} from "@/features/admin-assistant/tools";
import { insertCategory, insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb } from "../helpers/orders";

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

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

const admin = { id: "a", role: "admin", status: "active", isAnonymous: false } as never;
const customer = { id: "c", role: "customer", status: "active", isAnonymous: false } as never;
const run = (name: string, args: unknown, actor = admin) =>
  executeTool(name, args, { admin: actor, db: asDb(db) });
const errorOf = (out: { model: Record<string, unknown> }) => String(out.model.error ?? "");

describe("tool registry (AI-04)", () => {
  it("exposes exactly the 7 read tools, each with a declaration", () => {
    const names = ADMIN_TOOLS.map((t) => t.name);
    expect(names).toEqual([
      "sales_summary",
      "top_products",
      "low_stock",
      "orders_breakdown",
      "find_orders",
      "find_products",
      "list_categories",
    ]);
    expect(ADMIN_FUNCTION_DECLARATIONS.map((d) => d.name)).toEqual(names);
    // No write verbs and no free-form query argument anywhere.
    for (const d of ADMIN_FUNCTION_DECLARATIONS) {
      expect(d.name).not.toMatch(/create|update|delete|cancel|set_|mark|sql/);
      expect(Object.keys((d.parameters as { properties?: object }).properties ?? {})).not.toContain("sql");
    }
  });

  it("an unknown tool name gives an error and no table", async () => {
    for (const name of ["", "drop_table", "update_stock", "__proto__", "constructor"]) {
      const out = await run(name, {});
      expect(out.table).toBeNull();
      expect(out.model).toEqual({ error: "Unknown tool" });
    }
  });
});

describe("argument validation (AI-04)", () => {
  it("find_* limit is capped at 50 and top_products at 20; limit >= 1 and integer", () => {
    expect(findOrdersTool.args.safeParse({ limit: 50 }).success).toBe(true);
    expect(findOrdersTool.args.safeParse({ limit: 51 }).success).toBe(false);
    expect(findOrdersTool.args.safeParse({ limit: 0 }).success).toBe(false);
    expect(findOrdersTool.args.safeParse({ limit: 1.5 }).success).toBe(false);
    expect(findProductsTool.args.safeParse({ limit: 50 }).success).toBe(true);
    expect(findProductsTool.args.safeParse({ limit: 51 }).success).toBe(false);
    expect(lowStockTool.args.safeParse({ limit: 51 }).success).toBe(false);
    const range = { from: "2024-03-01", to: "2024-03-02" };
    expect(topProductsTool.args.safeParse({ ...range, limit: 20 }).success).toBe(true);
    expect(topProductsTool.args.safeParse({ ...range, limit: 21 }).success).toBe(false);
    expect(topProductsTool.args.safeParse({ ...range, limit: -1 }).success).toBe(false);
  });

  it("applies defaults (find 20, top_products 10, low_stock threshold 5)", () => {
    expect(findOrdersTool.args.parse({}).limit).toBe(20);
    expect(findProductsTool.args.parse({}).limit).toBe(20);
    expect(topProductsTool.args.parse({ from: "2024-03-01", to: "2024-03-02" }).limit).toBe(10);
    expect(lowStockTool.args.parse({})).toMatchObject({ limit: 20, threshold: 5 });
  });

  it('blank ("" or null) optional args are treated as omitted', () => {
    const o = findOrdersTool.args.parse({
      orderNumber: "",
      query: null,
      status: "",
      paymentStatus: null,
      paymentMethod: "",
      from: "",
      to: null,
      limit: "",
    });
    expect(o).toEqual({ limit: 20 });
    expect(findProductsTool.args.parse({ query: "", status: null, categorySlug: "", limit: null })).toEqual({ limit: 20 });
    expect(topProductsTool.args.parse({ from: "2024-03-01", to: "2024-03-02", sortBy: "", limit: "" })).toMatchObject({
      limit: 10,
      sortBy: undefined,
    });
    expect(lowStockTool.args.parse({ limit: "", threshold: null })).toEqual({ limit: 20, threshold: 5 });
  });

  it("rejects bad dates, impossible dates and from > to (via executeTool)", async () => {
    for (const bad of ["yesterday", "2024-13-01", "2024-02-30", "03/10/2024", "2024-3-1", "2024-03-10T00:00:00Z"]) {
      const out = await run("sales_summary", { from: bad, to: "2024-03-10" });
      expect(out.table).toBeNull();
      expect(errorOf(out)).toMatch(/Invalid arguments/);
    }
    expect(errorOf(await run("sales_summary", { from: "2024-03-01" }))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("find_orders", { from: "2024-03-05", to: "2024-03-01" }))).toMatch(/from must not be after to/);
    expect(errorOf(await run("find_orders", { from: "nope" }))).toMatch(/Invalid arguments/);
  });

  it("range reports reject > 92 days and from > to with a readable error", async () => {
    expect(errorOf(await run("sales_summary", { from: "2024-01-01", to: "2024-06-01" }))).toMatch(/92 days/);
    expect(errorOf(await run("top_products", { from: "2024-03-02", to: "2024-03-01" }))).toMatch(/must not be after/);
    expect(errorOf(await run("orders_breakdown", { from: "2024-01-01", to: "2024-06-01" }))).toMatch(/92 days/);
  });

  it("rejects invalid enum values for status / payment filters and sortBy", async () => {
    expect(errorOf(await run("find_orders", { status: "teleported" }))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("find_orders", { paymentStatus: "maybe" }))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("find_orders", { paymentMethod: "bitcoin" }))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("find_products", { status: "deleted" }))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("top_products", { from: "2024-03-01", to: "2024-03-02", sortBy: "profit" }))).toMatch(/Invalid arguments/);
  });

  it("non-object / missing args do not crash", async () => {
    expect((await run("list_categories", undefined)).table).not.toBeNull();
    expect(errorOf(await run("sales_summary", "oops"))).toMatch(/Invalid arguments/);
    expect(errorOf(await run("sales_summary", null))).toMatch(/Invalid arguments/);
  });
});

describe("authorization (AUTH-05)", () => {
  it("every tool refuses a non-admin actor with an error and no table", async () => {
    const args: Record<string, unknown> = {
      sales_summary: { from: "2024-03-01", to: "2024-03-02" },
      top_products: { from: "2024-03-01", to: "2024-03-02" },
      orders_breakdown: { from: "2024-03-01", to: "2024-03-02" },
    };
    const inactiveAdmin = { id: "a", role: "admin", status: "inactive" } as never;
    const guest = { id: "g", role: "admin", status: "active", isAnonymous: true } as never;
    for (const actor of [customer, inactiveAdmin, guest, null as never]) {
      for (const tool of ADMIN_TOOLS) {
        const out = await run(tool.name, args[tool.name] ?? {}, actor);
        expect(out.table).toBeNull();
        expect(out.model.error).toBeTruthy();
        expect(Object.keys(out.model)).toEqual(["error"]);
      }
    }
  });

  it("does not leak data to a customer even when matching rows exist", async () => {
    const c = await insertUser(db);
    await insertOrder(db, c.id, { shippingName: "Visible Only To Admin" });
    const out = await run("find_orders", {}, customer);
    expect(JSON.stringify(out)).not.toContain("Visible Only To Admin");
  });
});

describe("find_orders and the privacy projection (AI-05, AI-06)", () => {
  const EMAIL = "zelda.secret-9981@private-mail.test";
  const PHONE = "+63 917 555 0142";
  const ADDRESS = "Block 77 Lot 13 Hidden Lane Unique Barangay";

  async function seedOrder() {
    const c = await insertUser(db);
    return insertOrder(db, c.id, {
      contactEmail: EMAIL,
      shippingName: "Zelda Fitzgerald",
      shippingPhone: PHONE,
      shippingAddress: ADDRESS,
      status: "processing",
      paymentStatus: "paid",
      subtotal: "123.45",
      totalAmount: "123.45",
    });
  }

  it("AI-06: the model projection has no email, phone, address or '@'; the UI table has the email", async () => {
    const o = await seedOrder();
    const out = await run("find_orders", {});
    const modelJson = JSON.stringify(out.model);
    expect(modelJson).toContain(o.orderNumber);
    expect(modelJson).toContain("Zelda Fitzgerald"); // name is allowed
    for (const secret of [EMAIL, "zelda.secret", "private-mail", PHONE, "555 0142", "917", ADDRESS, "Hidden Lane", "@"]) {
      expect(modelJson).not.toContain(secret);
    }
    // Table rows for the admin UI keep the email.
    expect(out.table).not.toBeNull();
    expect(out.table!.rows[0].email).toBe(EMAIL);
    expect(out.table!.rows[0].orderNumber).toBe(o.orderNumber);
    // But never phone or address, even in the table.
    const tableJson = JSON.stringify(out.table);
    expect(tableJson).not.toContain(PHONE);
    expect(tableJson).not.toContain(ADDRESS);
  });

  it("AI-06: toModel never exposes the email even when the result contains it", async () => {
    await seedOrder();
    const result = await findOrdersTool.run({ admin, db: asDb(db) }, findOrdersTool.args.parse({}));
    expect(result.items[0].contactEmail).toBe(EMAIL); // the raw result has it ...
    expect(JSON.stringify(findOrdersTool.toModel(result, findOrdersTool.args.parse({})))).not.toContain("@"); // ... the projection does not
  });

  it("filters by order number (exact, case-insensitive), status, payment and a Manila date range", async () => {
    const c = await insertUser(db);
    const a = await insertOrder(db, c.id, { createdAt: new Date("2024-03-10T04:00:00Z"), status: "pending", paymentMethod: "cod" });
    const b = await insertOrder(db, c.id, { createdAt: new Date("2024-03-12T15:59:59Z"), status: "delivered", paymentStatus: "paid", paymentMethod: "stripe" });
    const nextDay = await insertOrder(db, c.id, { createdAt: new Date("2024-03-12T16:00:00Z") });
    const nums = async (args: object) => (await run("find_orders", args)).table!.rows.map((r) => r.orderNumber);

    expect(await nums({ orderNumber: a.orderNumber.toLowerCase() })).toEqual([a.orderNumber]);
    expect(await nums({ orderNumber: "PB-99999" })).toEqual([]);
    expect(await nums({ status: "delivered" })).toEqual([b.orderNumber]);
    expect(await nums({ paymentStatus: "paid" })).toEqual([b.orderNumber]);
    expect(await nums({ paymentMethod: "cod" })).toContain(a.orderNumber);
    expect(await nums({ paymentMethod: "stripe" })).toEqual([b.orderNumber]);
    expect(await nums({ from: "2024-03-10", to: "2024-03-12" })).toEqual([b.orderNumber, a.orderNumber]); // newest first
    expect(await nums({ from: "2024-03-13", to: "2024-03-13" })).toEqual([nextDay.orderNumber]);
  });

  it("returns at most `limit` rows and reports the matched total", async () => {
    const c = await insertUser(db);
    for (let i = 0; i < 4; i++) await insertOrder(db, c.id);
    const out = await run("find_orders", { limit: 2 });
    expect(out.table!.rows).toHaveLength(2);
    expect(out.model).toMatchObject({ matched: 4, shown: 2 });
  });

  it("an empty result is an empty table, not an error", async () => {
    const out = await run("find_orders", { query: "nobody-here" });
    expect(out.model).toMatchObject({ matched: 0, shown: 0, orders: [] });
    expect(out.table!.rows).toEqual([]);
  });
});

describe("find_products (AI-03)", () => {
  it("includes inactive and archived products with their stock", async () => {
    const cat = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await insertProduct(db, { name: "Active Chips", stock: 7, categoryId: cat.id });
    await insertProduct(db, { name: "Hidden Chips", stock: 0, status: "inactive", categoryId: cat.id });
    await insertProduct(db, { name: "Old Chips", stock: 3, status: "archived", categoryId: cat.id });
    const out = await run("find_products", { query: "Chips" });
    const rows = out.table!.rows;
    expect(rows.map((r) => r.name).sort()).toEqual(["Active Chips", "Hidden Chips", "Old Chips"]);
    expect(Object.fromEntries(rows.map((r) => [r.name, r.stock]))).toEqual({
      "Active Chips": 7,
      "Hidden Chips": 0,
      "Old Chips": 3,
    });
    const model = out.model as { products: { name: string; status: string; stock: number }[] };
    expect(model.products.find((p) => p.name === "Hidden Chips")).toMatchObject({ status: "inactive", stock: 0 });
  });

  it("filters by status and by category slug; price is shown as a formatted string to the model", async () => {
    const a = await insertCategory(db, { name: "Alpha", slug: "alpha" });
    const b = await insertCategory(db, { name: "Beta", slug: "beta" });
    await insertProduct(db, { name: "In Alpha", categoryId: a.id, amount: "1234.50" });
    await insertProduct(db, { name: "In Beta", categoryId: b.id, status: "inactive" });
    const alpha = await run("find_products", { categorySlug: "alpha" });
    expect(alpha.table!.rows.map((r) => r.name)).toEqual(["In Alpha"]);
    expect(alpha.table!.rows[0].price).toBe(123450); // cents for the UI
    expect(JSON.stringify(alpha.model)).toContain("1,234.50");
    const inactive = await run("find_products", { status: "inactive" });
    expect(inactive.table!.rows.map((r) => r.name)).toEqual(["In Beta"]);
  });

  it("an unknown category slug is an error result with no table", async () => {
    await insertCategory(db, { name: "Alpha", slug: "alpha" });
    const out = await run("find_products", { categorySlug: "does-not-exist" });
    expect(out.table).toBeNull();
    expect(errorOf(out)).toMatch(/Unknown category slug/);
  });

  it("respects limit and reports total", async () => {
    for (let i = 0; i < 5; i++) await insertProduct(db, { name: `Item ${i}` });
    const out = await run("find_products", { limit: 2 });
    expect(out.table!.rows).toHaveLength(2);
    expect(out.model).toMatchObject({ matched: 5, shown: 2 });
  });
});

describe("report tools end to end", () => {
  it("sales_summary, top_products, low_stock, orders_breakdown and list_categories return tables and money strings for the model", async () => {
    const c = await insertUser(db);
    const p = await insertProduct(db, { name: "Best Seller", stock: 2, amount: "50.00" });
    const o = await insertOrder(db, c.id, {
      paymentStatus: "paid",
      status: "delivered",
      subtotal: "100.00",
      totalAmount: "100.00",
      createdAt: new Date("2024-03-10T04:00:00Z"),
    });
    await db.insert(orderItems).values({ orderId: o.id, productId: p.id, productName: "Best Seller", unitPrice: "50.00", quantity: 2, lineTotal: "100.00" });
    const range = { from: "2024-03-10", to: "2024-03-10" };

    const sales = await run("sales_summary", range);
    expect(sales.model).toMatchObject({ orders: 1, timeZone: "Asia/Manila" });
    expect(sales.table!.rows).toEqual([{ date: "2024-03-10", orders: 1, revenue: 10000 }]);

    const top = await run("top_products", { ...range, sortBy: "quantity" });
    expect(top.table!.rows).toEqual([{ rank: 1, name: "Best Seller", quantity: 2, revenue: 10000 }]);
    expect(top.table!.title).toContain("quantity");

    const low = await run("low_stock", {});
    expect(low.table!.rows).toEqual([{ name: "Best Seller", stock: 2 }]);
    expect((await run("low_stock", { threshold: 1 })).table!.rows).toEqual([]);

    const br = await run("orders_breakdown", range);
    expect(br.model).toMatchObject({ totalOrders: 1 });
    expect(br.table!.rows).toHaveLength(2); // one status row + one payment row

    const cats = await run("list_categories", {});
    expect(cats.table!.rows.length).toBeGreaterThan(0);
    expect(cats.table!.columns.map((col) => col.key)).toEqual(["name", "slug", "status", "products"]);
  });

  it("table rows only use declared column keys and money columns hold integer cents", async () => {
    const c = await insertUser(db);
    await insertOrder(db, c.id, { subtotal: "9.99", totalAmount: "9.99" });
    const out = await run("find_orders", {});
    const keys = out.table!.columns.map((col) => col.key).sort();
    expect(Object.keys(out.table!.rows[0]).sort()).toEqual(keys);
    const money = out.table!.columns.filter((col) => col.type === "money");
    for (const col of money) expect(Number.isInteger(out.table!.rows[0][col.key])).toBe(true);
  });
});
