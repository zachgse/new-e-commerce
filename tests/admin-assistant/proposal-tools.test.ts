// Propose tools (D14 phase 2, AI-08, AI-09, AI-11, AI-12): they store a proposal and
// NEVER change business data; only the admin's confirm click does.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { executeTool } from "@/features/admin-assistant/tools";
import { PROPOSAL_TOOLS, runProposalTool } from "@/features/admin-assistant/proposal-tools";
import { MAX_PROPOSAL_ROWS } from "@/features/admin-assistant/protocol";
import type { AppUser } from "@/lib/auth/session";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb } from "../helpers/orders";
import { allProposals, bareOrder, mkAdmin, placeOrder, snapshotBusiness, toAppUser } from "../helpers/assistant";

let db: TestDb;
let close: () => Promise<void>;
let admin: AppUser;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  admin = await mkAdmin(db);
});

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

const propose = (name: string, args: unknown, over: { actor?: AppUser; requestText?: string } = {}) =>
  runProposalTool(name, args, { admin: "actor" in over ? over.actor! : admin, db: asDb(db), requestText: over.requestText ?? "do it" });

/** Expects an error result and that no proposal row was created. */
async function expectRejected(name: string, args: unknown, match?: RegExp) {
  const before = (await allProposals(db)).length;
  const out = await propose(name, args);
  expect(out.proposal).toBeNull();
  expect(typeof out.model.error).toBe("string");
  if (match) expect(String(out.model.error)).toMatch(match);
  expect(Object.keys(out.model)).toEqual(["error"]);
  expect((await allProposals(db)).length).toBe(before);
  return String(out.model.error);
}

async function fixtures() {
  const snacks = await insertCategory(db, { name: "Snacks", slug: "snacks" });
  const drinks = await insertCategory(db, { name: "Drinks", slug: "drinks" });
  const hidden = await insertCategory(db, { name: "Hidden", slug: "hidden", status: "inactive" });
  const chips = await insertProduct(db, { name: "Chips", slug: "chips", categoryId: snacks.id, stock: 5, amount: "10.00" });
  const soda = await insertProduct(db, { name: "Soda", slug: "soda", categoryId: drinks.id, stock: 8, amount: "20.00" });
  const pending = await bareOrder(db);
  const processing = await bareOrder(db, { status: "processing" });
  const delivered = await bareOrder(db, { status: "delivered" });
  const maya = await bareOrder(db, { paymentMethod: "maya" });
  return { snacks, drinks, hidden, chips, soda, pending, processing, delivered, maya };
}

// One valid call per tool, given the fixtures.
const validCalls = (f: Awaited<ReturnType<typeof fixtures>>): [string, unknown][] => [
  ["propose_create_category", { name: "Candy" }],
  ["propose_update_category", { category: "snacks", name: "Snack Foods" }],
  ["propose_set_category_status", { category: "snacks", status: "inactive" }],
  ["propose_create_product", { name: "Gum", price: 5.5, stock: 3, categorySlug: "snacks" }],
  ["propose_update_product", { items: [{ product: "chips", price: 12.5, stock: 9 }] }],
  ["propose_set_product_status", { products: ["chips"], status: "inactive" }],
  ["propose_set_order_status", { orders: [f.pending.orderNumber], status: "processing" }],
  ["propose_cancel_orders", { orders: [f.pending.orderNumber], reason: "customer asked" }],
  ["propose_set_cod_payment_status", { orders: [f.pending.orderNumber], paymentStatus: "paid" }],
];

describe("registry", () => {
  it("has exactly the 9 propose tools, every declaration is propose_*", () => {
    expect(PROPOSAL_TOOLS.map((t) => t.name)).toEqual([
      "propose_create_category",
      "propose_update_category",
      "propose_set_category_status",
      "propose_create_product",
      "propose_update_product",
      "propose_set_product_status",
      "propose_set_order_status",
      "propose_cancel_orders",
      "propose_set_cod_payment_status",
    ]);
  });

  it("an unknown tool name is rejected without a row", async () => {
    const out = await runProposalTool("propose_delete_everything", {}, { admin, db: asDb(db), requestText: "" });
    expect(out).toEqual({ model: { error: "Unknown tool" }, proposal: null });
    expect(await allProposals(db)).toHaveLength(0);
  });
});

describe("propose tools never change business data (AI-08)", () => {
  it("every propose call leaves products, categories and orders exactly as they were", async () => {
    const f = await fixtures();
    const before = await snapshotBusiness(db);
    for (const [name, args] of validCalls(f)) {
      const out = await propose(name, args);
      expect(out.proposal, `${name}: ${JSON.stringify(out.model)}`).not.toBeNull();
      expect(await snapshotBusiness(db), name).toBe(before);
    }
    expect(await allProposals(db)).toHaveLength(9);
  });

  it("failed propose calls also change nothing", async () => {
    const f = await fixtures();
    const before = await snapshotBusiness(db);
    await propose("propose_cancel_orders", { orders: [f.delivered.orderNumber] });
    await propose("propose_set_product_status", { products: ["nope"], status: "active" });
    expect(await snapshotBusiness(db)).toBe(before);
  });
});

describe("the stored proposal (AI-08, AI-11, D14 / database.md 9.7)", () => {
  it("a valid call inserts exactly one `proposed` row owned by the admin, expiring in about 10 minutes", async () => {
    await fixtures();
    const t0 = Date.now();
    const out = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" }, { requestText: "turn chips off" });
    const rows = await allProposals(db);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.id).toBe(out.proposal!.id);
    expect(row).toMatchObject({
      adminId: admin.id,
      kind: "set_product_status",
      status: "proposed",
      requestText: "turn chips off",
      results: null,
      confirmedAt: null,
      completedAt: null,
    });
    const ttl = row.expiresAt.getTime() - t0;
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThan(11 * 60_000);
    expect(out.proposal!.expiresAt).toBe(row.expiresAt.toISOString());
  });

  it("request_text is truncated to 1000 characters", async () => {
    await fixtures();
    await propose("propose_set_product_status", { products: ["chips"], status: "inactive" }, { requestText: "x".repeat(5000) });
    expect((await allProposals(db))[0].requestText).toHaveLength(1000);
  });

  it("an empty request text is stored as empty (executeTool without requestText)", async () => {
    await fixtures();
    const out = await executeTool("propose_set_product_status", { products: ["chips"], status: "inactive" }, { admin, db: asDb(db) });
    expect(out.table).toBeNull();
    expect(out.proposal).not.toBeNull();
    expect((await allProposals(db))[0].requestText).toBe("");
  });

  it("stores `expected` server-side but the client payload rows have no `expected` field (AI-11)", async () => {
    await fixtures();
    const out = await propose("propose_update_product", { items: [{ product: "chips", price: 12.5, stock: 9 }] });
    const stored = (await allProposals(db))[0].rows;
    expect(stored[0].expected).toEqual({ status: "active", amount: "10.00", stock: 5 });
    expect(out.proposal!.rows[0]).not.toHaveProperty("expected");
    expect(JSON.stringify(out.proposal)).not.toContain("expected");
  });
});

describe("the output the model sees (AI-06, AI-08)", () => {
  it("is only {proposalId, summary, rowCount, note}: no contact data, no claim of success", async () => {
    const f = await fixtures();
    for (const [name, args] of validCalls(f)) {
      const out = await propose(name, args);
      expect(Object.keys(out.model).sort(), name).toEqual(["note", "proposalId", "rowCount", "summary"]);
      expect(out.model.proposalId).toBe(out.proposal!.id);
      expect(out.model.rowCount).toBe(out.proposal!.rows.length);
      const json = JSON.stringify(out.model);
      for (const secret of ["c@example.com", "0917", "1 Street", "A B"]) expect(json).not.toContain(secret);
      expect(String(out.model.note)).toMatch(/awaiting admin confirmation/i);
      expect(String(out.model.note)).toMatch(/nothing has changed/i);
      expect(json).not.toMatch(/\b(succeeded|successfully|has been (updated|created|cancelled|applied))\b/i);
    }
  });

  it("order proposals never put customer contact data in the model output", async () => {
    const f = await fixtures();
    const out = await propose("propose_cancel_orders", { orders: [f.pending.orderNumber, f.processing.orderNumber] });
    const json = JSON.stringify(out.model);
    expect(json).not.toMatch(/example\.com|0917|Street/);
    expect(json).toContain(f.pending.orderNumber);
  });
});

describe("error paths create no proposal (AI-09)", () => {
  it("unknown category slug, product slug/id and order number", async () => {
    const f = await fixtures();
    await expectRejected("propose_update_category", { category: "nope", name: "X" }, /Unknown category slug/);
    await expectRejected("propose_set_category_status", { category: "nope", status: "inactive" }, /Unknown category slug/);
    await expectRejected("propose_create_product", { name: "G", price: 1, stock: 1, categorySlug: "nope" }, /Unknown category slug/);
    await expectRejected("propose_set_product_status", { products: ["nope"], status: "inactive" }, /No product matches/);
    await expectRejected("propose_set_product_status", { products: ["33333333-3333-4333-8333-333333333333"], status: "inactive" }, /No product matches/);
    await expectRejected("propose_update_product", { items: [{ product: "nope", price: 1 }] }, /No product matches/);
    await expectRejected("propose_cancel_orders", { orders: ["PB-999999"] }, /No order matches/);
    await expectRejected("propose_set_order_status", { orders: [f.pending.orderNumber, "PB-999999"], status: "processing" }, /No order matches/);
    await expectRejected("propose_set_cod_payment_status", { orders: ["PB-999999"], paymentStatus: "paid" }, /No order matches/);
  });

  it("one unknown identifier in a batch rejects the whole batch (nothing resolves partially)", async () => {
    await fixtures();
    await expectRejected("propose_set_product_status", { products: ["chips", "soda", "nope"], status: "inactive" }, /No product matches/);
  });

  it("duplicate identifiers (same slug, slug + id of one product, order number in two cases)", async () => {
    const f = await fixtures();
    await expectRejected("propose_set_product_status", { products: ["chips", "chips"], status: "inactive" }, /more than once/);
    await expectRejected("propose_set_product_status", { products: ["chips", f.chips.id], status: "inactive" }, /more than once/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", price: 1 }, { product: "chips", price: 2 }] }, /more than once/);
    await expectRejected("propose_cancel_orders", { orders: [f.pending.orderNumber, f.pending.orderNumber.toLowerCase()] }, /more than once/);
  });

  it("invalid order status transition, no-op, and `cancelled` is not a target of set_order_status", async () => {
    const f = await fixtures();
    await expectRejected("propose_set_order_status", { orders: [f.pending.orderNumber], status: "delivered" }, /cannot move/);
    await expectRejected("propose_set_order_status", { orders: [f.delivered.orderNumber], status: "processing" }, /cannot move/);
    await expectRejected("propose_set_order_status", { orders: [f.pending.orderNumber], status: "pending" }, /cannot move/); // no-op
    await expectRejected("propose_set_order_status", { orders: [f.pending.orderNumber], status: "cancelled" }, /Invalid arguments/);
    await expectRejected("propose_cancel_orders", { orders: [f.delivered.orderNumber] }, /cannot be cancelled/);
    await expectRejected("propose_set_order_status", { orders: [f.pending.orderNumber, f.delivered.orderNumber], status: "processing" }, /cannot move/);
  });

  it("refuses to propose shipped (needs a J&T tracking number, D16): no proposal, points to the order page", async () => {
    const f = await fixtures();
    const msg = await expectRejected("propose_set_order_status", { orders: [f.processing.orderNumber], status: "shipped" }, /tracking number/i);
    expect(msg).toMatch(/Mark shipped/);
    expect((await allProposals(db)).length).toBe(0);
  });

  it("no-ops: same status, same values", async () => {
    await fixtures();
    await expectRejected("propose_set_category_status", { category: "snacks", status: "active" }, /already active/);
    await expectRejected("propose_set_product_status", { products: ["chips"], status: "active" }, /Already active/);
    await expectRejected("propose_update_category", { category: "snacks", name: "Snacks" }, /Nothing to change/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", price: 10, stock: 5, name: "Chips" }] }, /nothing to change/);
  });

  it("payment: a Maya order sent to the COD tool; illegal or no-op payment moves", async () => {
    const f = await fixtures();
    await expectRejected("propose_set_cod_payment_status", { orders: [f.maya.orderNumber], paymentStatus: "paid" }, /Only COD orders/);
    await expectRejected("propose_set_cod_payment_status", { orders: [f.pending.orderNumber, f.maya.orderNumber], paymentStatus: "paid" }, /Only COD orders/);
    await expectRejected("propose_set_cod_payment_status", { orders: [f.pending.orderNumber], paymentStatus: "refunded" }, /cannot move/);
    await expectRejected("propose_set_cod_payment_status", { orders: [f.pending.orderNumber], paymentStatus: "unpaid" }, /cannot move/);
  });

  it("an inactive category cannot receive a new product or a moved product", async () => {
    await fixtures();
    await expectRejected("propose_create_product", { name: "G", price: 1, stock: 1, categorySlug: "hidden" }, /not active/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", categorySlug: "hidden" }] }, /not active/);
  });

  it("taken slugs and names", async () => {
    await fixtures();
    await expectRejected("propose_create_category", { name: "Fresh", slug: "snacks" }, /already in use/);
    await expectRejected("propose_create_category", { name: "snacks" }, /already exists/); // case-insensitive name
    await expectRejected("propose_update_category", { category: "drinks", slug: "snacks" }, /already in use/);
    await expectRejected("propose_update_category", { category: "drinks", name: "SNACKS" }, /already exists/);
    await expectRejected("propose_create_product", { name: "Another", slug: "chips", price: 1, stock: 1, categorySlug: "snacks" }, /already in use/);
  });

  it("stock together with stockDelta, a delta that would go below 0, and an overflow", async () => {
    await fixtures();
    await expectRejected("propose_update_product", { items: [{ product: "chips", stock: 3, stockDelta: 2 }] }, /either stock or stockDelta/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", stockDelta: -6 }] }, /cannot go down/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", stockDelta: 2_147_483_647 }] }, /too large/);
  });

  it("more than 50 rows is rejected, 50 is accepted", async () => {
    const snacks = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    const many = [];
    for (let i = 0; i < MAX_PROPOSAL_ROWS + 1; i++) {
      many.push(await insertProduct(db, { slug: `bulk-${i}`, categoryId: snacks.id, stock: 1 }));
    }
    const slugs = many.map((p) => p.slug);
    await expectRejected("propose_set_product_status", { products: slugs, status: "inactive" }, /Invalid arguments/);
    await expectRejected("propose_update_product", { items: slugs.map((product) => ({ product, stock: 2 })) }, /Invalid arguments/);
    const out = await propose("propose_set_product_status", { products: slugs.slice(0, 50), status: "inactive" });
    expect(out.proposal!.rows).toHaveLength(50);
  });

  it("a single bad item in a multi-edit rejects the whole proposal", async () => {
    await fixtures();
    await expectRejected(
      "propose_update_product",
      { items: [{ product: "chips", price: 11 }, { product: "soda", stock: 1, stockDelta: 1 }] },
      /Nothing was proposed/,
    );
  });

  it("invalid argument shapes: empty lists, negative values, bad prices, bad enums, non-integers", async () => {
    const f = await fixtures();
    await expectRejected("propose_set_product_status", { products: [], status: "inactive" }, /Invalid arguments/);
    await expectRejected("propose_set_product_status", { products: ["chips"], status: "deleted" }, /Invalid arguments/);
    await expectRejected("propose_set_category_status", { category: "snacks", status: "gone" }, /Invalid arguments/);
    await expectRejected("propose_create_product", { name: "G", price: -1, stock: 1, categorySlug: "snacks" }, /Invalid arguments/);
    await expectRejected("propose_create_product", { name: "G", price: 1, stock: -1, categorySlug: "snacks" }, /Invalid arguments/);
    await expectRejected("propose_create_product", { name: "G", price: 1, stock: 1.5, categorySlug: "snacks" }, /Invalid arguments/);
    await expectRejected("propose_create_product", { name: "G", price: 1.234, stock: 1, categorySlug: "snacks" }, /2 decimals/);
    await expectRejected("propose_create_product", { name: "", price: 1, stock: 1, categorySlug: "snacks" }, /Invalid arguments/);
    await expectRejected("propose_create_product", { price: 1, stock: 1, categorySlug: "snacks" }, /Invalid arguments/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", stock: -1 }] }, /Invalid arguments/);
    await expectRejected("propose_update_product", { items: [{ product: "chips", stock: 1.5 }] }, /Invalid arguments/);
    await expectRejected("propose_create_category", { name: "   " }, /Invalid arguments/);
    await expectRejected("propose_create_category", { name: "Okay", slug: "Not A Slug!" }, /./);
    await expectRejected("propose_cancel_orders", { orders: [f.pending.orderNumber], reason: "x".repeat(301) }, /Invalid arguments/);
    await expectRejected("propose_set_order_status", {}, /Invalid arguments/);
    await expectRejected("propose_cancel_orders", null, /Invalid arguments/);
  });
});

describe("what the rows contain", () => {
  it("stockDelta is converted to an absolute value; stock from/to are absolute", async () => {
    await fixtures();
    const up = await propose("propose_update_product", { items: [{ product: "chips", stockDelta: 3 }] });
    const down = await propose("propose_update_product", { items: [{ product: "soda", stockDelta: -2 }] });
    const abs = await propose("propose_update_product", { items: [{ product: "chips", stock: 0 }] });
    expect(up.proposal!.rows[0].changes.stock).toEqual({ from: 5, to: 8 });
    expect(down.proposal!.rows[0].changes.stock).toEqual({ from: 8, to: 6 });
    expect(abs.proposal!.rows[0].changes.stock).toEqual({ from: 5, to: 0 });
    const stored = (await allProposals(db)).flatMap((r) => r.rows);
    expect(JSON.stringify(stored)).not.toContain("stockDelta");
    expect(stored.map((r) => r.expected.stock).sort()).toEqual([5, 5, 8]);
  });

  it("price becomes an exact 2-decimal string and expected holds the current price", async () => {
    await fixtures();
    const out = await propose("propose_update_product", { items: [{ product: "chips", price: 12.3 }] });
    expect(out.proposal!.rows[0].changes.amount).toEqual({ from: "10.00", to: "12.30" });
    expect((await allProposals(db))[0].rows[0].expected).toMatchObject({ amount: "10.00", status: "active" });
  });

  it("create_product is always inactive with no image, whatever the model sends", async () => {
    const f = await fixtures();
    const out = await propose("propose_create_product", {
      name: "Gum",
      price: 5.5,
      stock: 3,
      categorySlug: "snacks",
      status: "active",
      image: "https://evil.test/x.png",
    });
    const row = out.proposal!.rows[0];
    expect(row.entityId).toBeNull();
    expect(row.changes.status).toEqual({ from: null, to: "inactive" });
    expect(row.changes.amount.to).toBe("5.50");
    expect(row.changes.stock.to).toBe(3);
    expect(row.changes.categoryId.to).toBe(f.snacks.id);
    expect(Object.keys(row.changes)).not.toContain("image");
    expect(JSON.stringify(row)).not.toContain("evil.test");
    expect(out.proposal!.summary).toMatch(/inactive/i);
  });

  it("cancel rows flag paid orders, carry the reason, and set no stock claim", async () => {
    const f = await fixtures();
    const paid = await bareOrder(db, { paymentStatus: "paid" });
    const out = await propose("propose_cancel_orders", { orders: [paid.orderNumber, f.pending.orderNumber], reason: "dup" });
    const [a, b] = out.proposal!.rows;
    expect(a.label).toBe(paid.orderNumber);
    expect(b.label).toBe(f.pending.orderNumber);
    for (const r of [a, b]) expect(r.label).not.toMatch(/A B|refund/i); // no customer name in the label
    expect((a as { meta?: Record<string, unknown> }).meta).toMatchObject({ refundWarning: true });
    expect((b as { meta?: Record<string, unknown> }).meta?.refundWarning).toBeUndefined();
    expect(a.changes.reason).toEqual({ from: null, to: "dup" });
    const stored = (await allProposals(db))[0].rows;
    expect(stored[0].expected).toEqual({ status: "pending", paymentStatus: "paid" });
  });

  it("resolves a product by id as well as by slug, keeping the given order", async () => {
    const f = await fixtures();
    const out = await propose("propose_set_product_status", { products: [f.soda.id, "chips"], status: "inactive" });
    expect(out.proposal!.rows.map((r) => r.entityId)).toEqual([f.soda.id, f.chips.id]);
    expect(out.proposal!.rows.map((r) => r.rowId)).toEqual(["r1", "r2"]);
  });

  it("order numbers are matched case-insensitively", async () => {
    const f = await fixtures();
    const out = await propose("propose_set_order_status", { orders: [f.pending.orderNumber.toLowerCase()], status: "processing" });
    expect(out.proposal!.rows[0].entityId).toBe(f.pending.id);
  });

  it("a stock-moving order between listing and proposing is read fresh", async () => {
    const f = await fixtures();
    await placeOrder(db, [{ productId: f.chips.id, quantity: 2 }]);
    const out = await propose("propose_update_product", { items: [{ product: "chips", stockDelta: 1 }] });
    expect(out.proposal!.rows[0].changes.stock).toEqual({ from: 3, to: 4 });
  });
});

describe("authorization (AUTH-05, AI-01)", () => {
  it("a customer, an inactive admin, an anonymous user and a system actor are rejected with no row", async () => {
    await fixtures();
    const customer = toAppUser({ id: admin.id, email: "c@x.com", role: "customer" });
    const inactive = toAppUser({ id: admin.id, email: "i@x.com", role: "admin", status: "inactive" });
    const anon = { ...toAppUser({ id: admin.id, email: "a@x.com", role: "admin" }), isAnonymous: true } as AppUser;
    const system = { id: null, role: "system" } as unknown as AppUser;
    const args = { products: ["chips"], status: "inactive" };
    for (const actor of [customer, inactive, anon, system]) {
      const out = await propose("propose_set_product_status", args, { actor });
      expect(out.proposal).toBeNull();
      expect(typeof out.model.error).toBe("string");
    }
    expect(await allProposals(db)).toHaveLength(0);
  });

  it("a missing actor is rejected without a row or a crash", async () => {
    await fixtures();
    const out = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" }, { actor: null as unknown as AppUser });
    expect(out.proposal).toBeNull();
    expect(await allProposals(db)).toHaveLength(0);
  });

  it("every tool rejects a customer through executeTool", async () => {
    const f = await fixtures();
    const customer = toAppUser({ id: admin.id, email: "c@x.com", role: "customer" });
    for (const [name, args] of validCalls(f)) {
      const out = await executeTool(name, args, { admin: customer, db: asDb(db), requestText: "x" });
      expect(out.proposal, name).toBeNull();
      expect(out.model.error, name).toBeTruthy();
    }
    expect(await allProposals(db)).toHaveLength(0);
  });
});
