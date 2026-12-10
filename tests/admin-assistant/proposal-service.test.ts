// confirmProposal / cancelProposal (D14 phase 2, AI-08, AI-10..AI-13, AI-15, INV-06/07):
// single-use claim, per-row independence, stale-state detection, ownership, expiry.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { adminAssistantActions, categories, orders, products } from "@/lib/db/schema";
import { runProposalTool } from "@/features/admin-assistant/proposal-tools";
import {
  cancelProposal,
  confirmProposal,
  type ConfirmHooks,
} from "@/features/admin-assistant/proposal-service";
import { cancelOrder } from "@/features/orders/services/order-service";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { AppUser } from "@/lib/auth/session";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, rejection, stockOf } from "../helpers/orders";
import { bareOrder, mkAdmin, noopHooks, placeOrder, proposalById, toAppUser } from "../helpers/assistant";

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

async function propose(name: string, args: unknown, actor: AppUser = admin): Promise<string> {
  const out = await runProposalTool(name, args, { admin: actor, db: asDb(db), requestText: "test request" });
  if (!out.proposal) throw new Error(`propose failed: ${JSON.stringify(out.model)}`);
  return out.proposal.id;
}
const confirm = (id: string, excluded?: string[], hooks?: ConfirmHooks, actor: AppUser = admin) =>
  confirmProposal(asDb(db), actor, { id, excludedRowIds: excluded }, hooks ?? noopHooks());

function spyHooks() {
  return {
    productsChanged: vi.fn(),
    categoriesChanged: vi.fn(),
    orderChanged: vi.fn(),
    orderCancelled: vi.fn(),
  } satisfies ConfirmHooks;
}

const productRow = async (id: string) => (await db.select().from(products).where(eq(products.id, id)))[0];
const categoryRow = async (id: string) => (await db.select().from(categories).where(eq(categories.id, id)))[0];
const setProduct = (id: string, v: Partial<typeof products.$inferInsert>) => db.update(products).set(v).where(eq(products.id, id));
const setCategory = (id: string, v: Partial<typeof categories.$inferInsert>) => db.update(categories).set(v).where(eq(categories.id, id));
const setOrder = (id: string, v: Partial<typeof orders.$inferInsert>) => db.update(orders).set(v).where(eq(orders.id, id));
const outcomes = (r: { results: { outcome: string }[] }) => r.results.map((x) => x.outcome);

async function base() {
  const snacks = await insertCategory(db, { name: "Snacks", slug: "snacks" });
  const drinks = await insertCategory(db, { name: "Drinks", slug: "drinks" });
  const chips = await insertProduct(db, { name: "Chips", slug: "chips", categoryId: snacks.id, stock: 5, amount: "10.00" });
  const soda = await insertProduct(db, { name: "Soda", slug: "soda", categoryId: drinks.id, stock: 8, amount: "20.00" });
  return { snacks, drinks, chips, soda };
}

// ------------------------------------------------------------ happy paths

describe("confirm: every kind applies through the real services (AI-10)", () => {
  it("create_category: creates an active category, slug generated from the name", async () => {
    const id = await propose("propose_create_category", { name: "Candy Corner", description: "Sweet" });
    const r = await confirm(id);
    expect(r).toMatchObject({ id, status: "completed" });
    expect(outcomes(r)).toEqual(["applied"]);
    const [cat] = await db.select().from(categories).where(eq(categories.name, "Candy Corner"));
    expect(cat).toMatchObject({ slug: "candy-corner", status: "active", description: "Sweet" });
    expect(r.results[0].entityId).toBe(cat.id);
  });

  it("create_category with an explicit slug", async () => {
    const id = await propose("propose_create_category", { name: "Candy", slug: "sweets" });
    await confirm(id);
    expect((await db.select().from(categories))[0].slug).toBe("sweets");
  });

  it("update_category: renames and re-describes", async () => {
    const { snacks } = await base();
    const id = await propose("propose_update_category", { category: "snacks", name: "Snack Foods", description: "Yum" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied"]);
    expect(await categoryRow(snacks.id)).toMatchObject({ name: "Snack Foods", description: "Yum", slug: "snacks", status: "active" });
  });

  it("set_category_status: deactivates", async () => {
    const { snacks } = await base();
    const r = await confirm(await propose("propose_set_category_status", { category: "snacks", status: "inactive" }));
    expect(outcomes(r)).toEqual(["applied"]);
    expect((await categoryRow(snacks.id)).status).toBe("inactive");
  });

  it("create_product: inactive, expected price/stock/category, no image (AI-12)", async () => {
    const { snacks } = await base();
    const r = await confirm(
      await propose("propose_create_product", { name: "Gum", price: 5.5, stock: 3, categorySlug: "snacks", description: "Minty" }),
    );
    expect(outcomes(r)).toEqual(["applied"]);
    const [gum] = await db.select().from(products).where(eq(products.name, "Gum"));
    expect(gum).toMatchObject({ status: "inactive", amount: "5.50", stock: 3, categoryId: snacks.id, description: "Minty" });
    expect(gum.image).toBeNull();
    expect(gum.slug).toBe("gum");
    expect(r.results[0].entityId).toBe(gum.id);
    expect(r.results[0].message).toMatch(/inactive/i);
  });

  it("update_product: name, price, stock, category and description in one row", async () => {
    const { chips, drinks } = await base();
    const id = await propose("propose_update_product", {
      items: [{ product: "chips", name: "Crisps", price: 12.5, stock: 9, categorySlug: "drinks", description: "Crunchy" }],
    });
    expect(outcomes(await confirm(id))).toEqual(["applied"]);
    expect(await productRow(chips.id)).toMatchObject({
      name: "Crisps",
      amount: "12.50",
      stock: 9,
      categoryId: drinks.id,
      description: "Crunchy",
      status: "active",
      slug: "chips",
    });
  });

  it("update_product with stockDelta applies the absolute value computed at proposal time", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", stockDelta: -2 }] });
    await confirm(id);
    expect((await productRow(chips.id)).stock).toBe(3);
  });

  it("set_product_status: several products, including archive", async () => {
    const { chips, soda } = await base();
    const r = await confirm(await propose("propose_set_product_status", { products: ["chips", "soda"], status: "archived" }));
    expect(outcomes(r)).toEqual(["applied", "applied"]);
    expect((await productRow(chips.id)).status).toBe("archived");
    expect((await productRow(soda.id)).status).toBe("archived");
  });

  it("set_order_status: moves the order and writes a history row", async () => {
    const o = await bareOrder(db);
    const r = await confirm(await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" }));
    expect(outcomes(r)).toEqual(["applied"]);
    expect((await getOrder(db, o.id)).status).toBe("processing");
    expect((await historyOf(db, o.id)).map((h) => h.status)).toContain("processing");
  });

  it("cancel_orders: cancels, restores stock, records the reason", async () => {
    const { chips } = await base();
    const placed = await placeOrder(db, [{ productId: chips.id, quantity: 2 }]);
    expect(await stockOf(db, chips.id)).toBe(3);
    const num = (await getOrder(db, placed.orderId)).orderNumber;
    const r = await confirm(await propose("propose_cancel_orders", { orders: [num], reason: "out of courier" }));
    expect(outcomes(r)).toEqual(["applied"]);
    expect(r.results[0].message).toMatch(/stock restored/i);
    expect((await getOrder(db, placed.orderId)).status).toBe("cancelled");
    expect(await stockOf(db, chips.id)).toBe(5);
    expect((await historyOf(db, placed.orderId)).some((h) => h.status === "cancelled" && /out of courier/.test(h.note ?? ""))).toBe(true);
  });

  it("set_cod_payment_status: unpaid -> paid moves a pending order to processing (D16)", async () => {
    const o = await bareOrder(db);
    const r = await confirm(await propose("propose_set_cod_payment_status", { orders: [o.orderNumber], paymentStatus: "paid" }));
    expect(outcomes(r)).toEqual(["applied"]);
    const fresh = await getOrder(db, o.id);
    expect(fresh.paymentStatus).toBe("paid");
    expect(fresh.status).toBe("processing");
  });
});

// ----------------------------------------------------- claim and lifecycle

describe("single use, ownership, expiry, cancellation (AI-08, AI-13, database.md 9.7)", () => {
  it("the claim sets confirmed_at, completion sets completed_at and per-row results", async () => {
    const { chips } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    const before = await proposalById(db, id);
    expect(before).toMatchObject({ status: "proposed", confirmedAt: null, completedAt: null, results: null });
    await confirm(id);
    const after = await proposalById(db, id);
    expect(after.status).toBe("completed");
    expect(after.confirmedAt).toBeInstanceOf(Date);
    expect(after.completedAt).toBeInstanceOf(Date);
    expect(after.completedAt!.getTime()).toBeGreaterThanOrEqual(after.confirmedAt!.getTime());
    expect(after.results).toEqual([{ rowId: "r1", outcome: "applied", message: 'Product is now inactive.' }]);
    expect((await productRow(chips.id)).status).toBe("inactive");
  });

  it("a second confirm is a ConflictError and nothing applies twice", async () => {
    const { chips } = await base();
    const placed = await placeOrder(db, [{ productId: chips.id, quantity: 2 }]);
    const num = (await getOrder(db, placed.orderId)).orderNumber;
    const id = await propose("propose_cancel_orders", { orders: [num] });
    await confirm(id);
    const err = await rejection(confirm(id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/already confirmed/i);
    expect(await stockOf(db, chips.id)).toBe(5); // restored once, not twice
    expect((await proposalById(db, id)).status).toBe("completed");
  });

  it("two confirms issued together: exactly one wins, effects apply once", async () => {
    const id = await propose("propose_create_category", { name: "Once Only" });
    const settled = await Promise.allSettled([confirm(id), confirm(id)]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const lost = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect(await db.select().from(categories).where(eq(categories.name, "Once Only"))).toHaveLength(1);
  });

  it("a confirm after the proposal is already executing (claimed, not completed) is rejected and runs nothing", async () => {
    await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await db.update(adminAssistantActions).set({ status: "executing", confirmedAt: new Date() }).where(eq(adminAssistantActions.id, id));
    expect(await rejection(confirm(id))).toBeInstanceOf(ConflictError);
    expect((await db.select().from(products).where(eq(products.slug, "chips")))[0].status).toBe("active");
  });

  it("another admin's proposal cannot be confirmed or cancelled, and stays proposed", async () => {
    await base();
    const other = await mkAdmin(db);
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" }, other);
    expect(await rejection(confirm(id))).toBeInstanceOf(NotFoundError);
    expect(await rejection(cancelProposal(asDb(db), admin, id))).toBeInstanceOf(NotFoundError);
    expect((await proposalById(db, id)).status).toBe("proposed");
    expect((await db.select().from(products).where(eq(products.slug, "chips")))[0].status).toBe("active");
  });

  it("an unknown or malformed id is NotFound", async () => {
    expect(await rejection(confirm("33333333-3333-4333-8333-333333333333"))).toBeInstanceOf(NotFoundError);
    expect(await rejection(confirm("not-a-uuid"))).toBeInstanceOf(NotFoundError);
    expect(await rejection(cancelProposal(asDb(db), admin, "not-a-uuid"))).toBeInstanceOf(NotFoundError);
  });

  it("a non-admin cannot confirm or cancel", async () => {
    await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    const customer = toAppUser({ id: admin.id, email: "c@x.com", role: "customer" });
    expect(await rejection(confirm(id, undefined, undefined, customer))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(cancelProposal(asDb(db), customer, id))).toBeInstanceOf(ForbiddenError);
    expect((await proposalById(db, id)).status).toBe("proposed");
  });

  it("an expired proposal is a ConflictError, the row becomes `expired`, nothing is applied", async () => {
    const { chips } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await db.update(adminAssistantActions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(adminAssistantActions.id, id));
    const err = await rejection(confirm(id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/expired/i);
    const row = await proposalById(db, id);
    expect(row.status).toBe("expired");
    expect(row.confirmedAt).toBeNull();
    expect((await productRow(chips.id)).status).toBe("active");
    // still expired (and still a conflict) the next time
    expect(await rejection(confirm(id))).toBeInstanceOf(ConflictError);
  });

  it("a cancelled proposal cannot be confirmed", async () => {
    const { chips } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await cancelProposal(asDb(db), admin, id);
    const err = await rejection(confirm(id));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/cancelled/i);
    expect((await productRow(chips.id)).status).toBe("active");
  });

  it("cancelProposal: proposed -> cancelled, idempotent, no business change", async () => {
    await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    expect(await cancelProposal(asDb(db), admin, id)).toEqual({ id, status: "cancelled" });
    expect(await cancelProposal(asDb(db), admin, id)).toEqual({ id, status: "cancelled" });
    expect((await proposalById(db, id)).status).toBe("cancelled");
    expect((await db.select().from(products).where(eq(products.slug, "chips")))[0].status).toBe("active");
  });

  it("cancelProposal after confirm is a ConflictError and leaves the row completed", async () => {
    await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await confirm(id);
    expect(await rejection(cancelProposal(asDb(db), admin, id))).toBeInstanceOf(ConflictError);
    expect((await proposalById(db, id)).status).toBe("completed");
  });

  it("cancelProposal on an expired proposal is a ConflictError and marks it expired", async () => {
    await base();
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await db.update(adminAssistantActions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(adminAssistantActions.id, id));
    expect(await rejection(cancelProposal(asDb(db), admin, id))).toBeInstanceOf(ConflictError);
    expect((await proposalById(db, id)).status).toBe("expired");
  });
});

// ------------------------------------------------------------- exclusions

describe("excluded rows (AI-13)", () => {
  it("ids that are not in the proposal are rejected BEFORE claiming (status stays proposed)", async () => {
    const { chips } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips", "soda"], status: "inactive" });
    const err = await rejection(confirm(id, ["r1", "r99"]));
    expect(err).toBeInstanceOf(ValidationError);
    const row = await proposalById(db, id);
    expect(row.status).toBe("proposed");
    expect(row.confirmedAt).toBeNull();
    expect((await productRow(chips.id)).status).toBe("active");
    // and it can still be confirmed properly afterwards
    expect(outcomes(await confirm(id, ["r1"]))).toEqual(["excluded", "applied"]);
  });

  it("excluding some rows applies only the others", async () => {
    const { chips, soda } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips", "soda"], status: "inactive" });
    const r = await confirm(id, ["r2"]);
    expect(r.results).toEqual([
      expect.objectContaining({ rowId: "r1", outcome: "applied" }),
      { rowId: "r2", outcome: "excluded" },
    ]);
    expect((await productRow(chips.id)).status).toBe("inactive");
    expect((await productRow(soda.id)).status).toBe("active");
  });

  it("excluding every row completes the proposal with all `excluded` and changes nothing", async () => {
    const { chips, soda } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", price: 11 }, { product: "soda", price: 22 }] });
    const r = await confirm(id, ["r1", "r2"]);
    expect(r.status).toBe("completed");
    expect(outcomes(r)).toEqual(["excluded", "excluded"]);
    const row = await proposalById(db, id);
    expect(row.status).toBe("completed");
    expect(row.results).toEqual([
      { rowId: "r1", outcome: "excluded" },
      { rowId: "r2", outcome: "excluded" },
    ]);
    expect((await productRow(chips.id)).amount).toBe("10.00");
    expect((await productRow(soda.id)).amount).toBe("20.00");
  });
});

// ------------------------------------------------------ per-row independence

describe("per-row independence (AI-13)", () => {
  it("in a batch of 3 orders one changed since proposing: that row is skipped, the other 2 apply", async () => {
    const o1 = await bareOrder(db);
    const o2 = await bareOrder(db);
    const o3 = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o1.orderNumber, o2.orderNumber, o3.orderNumber], status: "processing" });
    await setOrder(o2.id, { status: "processing" }); // someone else moved it
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied", "skipped", "applied"]);
    expect(r.results[1].message).toMatch(/changed since proposed/i);
    expect((await getOrder(db, o1.id)).status).toBe("processing");
    expect((await getOrder(db, o3.id)).status).toBe("processing");
    expect((await proposalById(db, id)).results!.map((x) => x.outcome)).toEqual(["applied", "skipped", "applied"]);
  });

  it("a failed row (record gone) does not stop the rows after it", async () => {
    const { chips, soda } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips", "soda"], status: "inactive" });
    // chips can no longer be found, but the other row must still run
    await db.delete(products).where(eq(products.id, chips.id));
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed", "applied"]);
    expect(r.results[0].message).toBeTruthy();
    expect((await productRow(soda.id)).status).toBe("inactive");
  });

  it("an unexpected service error is `failed` with a generic message (no internals), and later rows still run", async () => {
    const o1 = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o1.orderNumber], status: "processing" });
    const real = asDb(db);
    // The first transaction is the claim (+ its audit entry); only row-level ones explode.
    let txCalls = 0;
    const exploding = new Proxy(real, {
      get(target, prop) {
        if (prop === "transaction") {
          return (...args: unknown[]) =>
            ++txCalls === 1
              ? (target.transaction as (...a: unknown[]) => Promise<unknown>).apply(target, args)
              : Promise.reject(new Error("secret internal boom"));
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const r = await confirmProposal(exploding, admin, { id }, noopHooks());
    expect(outcomes(r)).toEqual(["failed"]);
    expect(r.results[0].message).toBe("Something went wrong. This item was not changed.");
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(JSON.stringify((await proposalById(db, id)).results)).not.toContain("secret");
    expect((await proposalById(db, id)).status).toBe("completed");
    expect((await getOrder(db, o1.id)).status).toBe("pending");
    expect(errSpy).toHaveBeenCalled();
  });
});

// ------------------------------------------------------------ stale checks

describe("stale-state detection per guarded field (AI-11)", () => {
  it("order status", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_cancel_orders", { orders: [o.orderNumber] });
    await setOrder(o.id, { status: "processing" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect(r.results[0].message).toMatch(/changed since proposed/i);
    expect((await getOrder(db, o.id)).status).toBe("processing");
  });

  it("order status moved to the very status that was proposed is still `skipped` (not silently applied)", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await setOrder(o.id, { status: "processing" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect((await historyOf(db, o.id)).filter((h) => h.status === "processing")).toHaveLength(0);
  });

  it("a stale stored shipped proposal fails cleanly: no tracking, no status change, no throw (D16)", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await setOrder(o.id, { status: "processing" });
    // Simulate an older proposal stored before the assistant lost the ability to ship.
    const row = (await proposalById(db, id)).rows[0];
    const stale = { ...row, changes: { ...row.changes, status: { from: "processing", to: "shipped" } }, expected: { ...row.expected, status: "processing" } };
    await db.update(adminAssistantActions).set({ rows: [stale] }).where(eq(adminAssistantActions.id, id));
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed"]);
    expect(r.results[0].message).toMatch(/tracking/i);
    expect(await getOrder(db, o.id)).toMatchObject({ status: "processing", trackingNumber: null, courier: null, shippedAt: null });
    expect(await historyOf(db, o.id)).toHaveLength(0);
  });

  it("order payment status (cancel proposed while unpaid, then paid)", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_cancel_orders", { orders: [o.orderNumber] });
    await setOrder(o.id, { paymentStatus: "paid" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect((await getOrder(db, o.id)).status).toBe("pending");
  });

  it("order payment status (payment move proposed, then changed by someone else)", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_cod_payment_status", { orders: [o.orderNumber], paymentStatus: "paid" });
    await setOrder(o.id, { paymentStatus: "failed" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("failed");
  });

  it("product stock: an order placed between propose and confirm", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", stock: 20 }] });
    await placeOrder(db, [{ productId: chips.id, quantity: 2 }]);
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect(r.results[0].message).toMatch(/changed since proposed/i);
    expect(await stockOf(db, chips.id)).toBe(3); // the order's deduction is not overwritten
  });

  it("product stock via stockDelta is just as guarded", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", stockDelta: 10 }] });
    await placeOrder(db, [{ productId: chips.id, quantity: 1 }]);
    expect(outcomes(await confirm(id))).toEqual(["skipped"]);
    expect(await stockOf(db, chips.id)).toBe(4);
  });

  it("a non-stock edit does not overwrite stock that changed in the meantime (no lost update)", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", name: "Crisps" }] });
    await placeOrder(db, [{ productId: chips.id, quantity: 2 }]);
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied"]);
    const row = await productRow(chips.id);
    expect(row.name).toBe("Crisps");
    expect(row.stock).toBe(3);
  });

  it("product status (update_product)", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", price: 12 }] });
    await setProduct(chips.id, { status: "inactive" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    const row = await productRow(chips.id);
    expect(row.status).toBe("inactive");
    expect(row.amount).toBe("10.00");
  });

  it("product status (set_product_status), including a concurrent archive", async () => {
    const { chips, soda } = await base();
    const id = await propose("propose_set_product_status", { products: ["chips", "soda"], status: "inactive" });
    await setProduct(chips.id, { status: "archived" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped", "applied"]);
    expect((await productRow(chips.id)).status).toBe("archived");
    expect((await productRow(soda.id)).status).toBe("inactive");
  });

  it("product price", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", price: 12.5 }] });
    await setProduct(chips.id, { amount: "15.00" });
    expect(outcomes(await confirm(id))).toEqual(["skipped"]);
    expect((await productRow(chips.id)).amount).toBe("15.00");
  });

  it("product category", async () => {
    const { chips, drinks } = await base();
    const other = await insertCategory(db, { name: "Other", slug: "other" });
    const id = await propose("propose_update_product", { items: [{ product: "chips", categorySlug: "drinks" }] });
    await setProduct(chips.id, { categoryId: other.id });
    expect(outcomes(await confirm(id))).toEqual(["skipped"]);
    const row = await productRow(chips.id);
    expect(row.categoryId).toBe(other.id);
    expect(row.categoryId).not.toBe(drinks.id);
  });

  it("a rename does not clobber a price edited in the meantime", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", name: "Crisps" }] });
    await setProduct(chips.id, { amount: "15.00" });
    expect(outcomes(await confirm(id))).toEqual(["applied"]);
    expect(await productRow(chips.id)).toMatchObject({ name: "Crisps", amount: "15.00" });
  });

  it("category name (update_category)", async () => {
    const { snacks } = await base();
    const id = await propose("propose_update_category", { category: "snacks", description: "New text" });
    await setCategory(snacks.id, { name: "Munchies" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["skipped"]);
    expect(await categoryRow(snacks.id)).toMatchObject({ name: "Munchies", description: null });
  });

  it("category status (update_category and set_category_status)", async () => {
    const { snacks, drinks } = await base();
    const a = await propose("propose_update_category", { category: "snacks", name: "Snack Foods" });
    const b = await propose("propose_set_category_status", { category: "drinks", status: "inactive" });
    await setCategory(snacks.id, { status: "inactive" });
    await setCategory(drinks.id, { status: "archived" });
    expect(outcomes(await confirm(a))).toEqual(["skipped"]);
    expect(outcomes(await confirm(b))).toEqual(["skipped"]);
    expect((await categoryRow(snacks.id)).name).toBe("Snacks");
    expect((await categoryRow(drinks.id)).status).toBe("archived");
  });

  it("category name (set_category_status)", async () => {
    const { drinks } = await base();
    const id = await propose("propose_set_category_status", { category: "drinks", status: "inactive" });
    await setCategory(drinks.id, { name: "Beverages" });
    expect(outcomes(await confirm(id))).toEqual(["skipped"]);
    expect((await categoryRow(drinks.id)).status).toBe("active");
  });
});

describe("new guards via confirm and completion failure", () => {
  it("a price-only update preserves a concurrent rename: applied, the new name is kept and the new price written", async () => {
    const { chips } = await base();
    const id = await propose("propose_update_product", { items: [{ product: "chips", price: 12.5 }] });
    await setProduct(chips.id, { name: "Crisps" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied"]);
    expect(await productRow(chips.id)).toMatchObject({ name: "Crisps", amount: "12.50" });
  });

  it("an update_category rename preserves a concurrent description change: applied, new name, description kept", async () => {
    const { snacks } = await base();
    const id = await propose("propose_update_category", { category: "snacks", name: "Snack Foods" });
    await setCategory(snacks.id, { description: "edited elsewhere" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied"]);
    expect(await categoryRow(snacks.id)).toMatchObject({ name: "Snack Foods", description: "edited elsewhere" });
  });

  it("if the final completion UPDATE throws, confirm still returns the per-row results and does not throw", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    const real = asDb(db);
    const flaky = new Proxy(real, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if (prop !== "update") return typeof v === "function" ? v.bind(target) : v;
        let calls = 0;
        // 1st update = the claim; later top-level updates (the completion) fail.
        return (...args: unknown[]) => {
          if (++calls > 1) throw new Error("connection lost");
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const r = await confirmProposal(flaky, admin, { id }, noopHooks());
    expect(r.status).toBe("completed");
    expect(outcomes(r)).toEqual(["applied"]);
    expect((await getOrder(db, o.id)).status).toBe("processing");
  });
});

// ------------------------------------------------------------ rule checks

describe("business rules are re-checked at execution", () => {
  it("cancel restores stock exactly once: confirm, then a manual cancel restores nothing more", async () => {
    const { chips } = await base();
    const placed = await placeOrder(db, [{ productId: chips.id, quantity: 3 }]);
    const num = (await getOrder(db, placed.orderId)).orderNumber;
    expect(await stockOf(db, chips.id)).toBe(2);
    const r = await confirm(await propose("propose_cancel_orders", { orders: [num] }));
    expect(outcomes(r)).toEqual(["applied"]);
    expect(await stockOf(db, chips.id)).toBe(5);
    const again = await cancelOrder(asDb(db), admin, placed.orderId);
    expect(again).toMatchObject({ changed: false, stockRestored: false });
    expect(await stockOf(db, chips.id)).toBe(5);
  });

  it("a manual cancel BEFORE confirm makes the row skipped and restores nothing a second time", async () => {
    const { chips } = await base();
    const placed = await placeOrder(db, [{ productId: chips.id, quantity: 3 }]);
    const num = (await getOrder(db, placed.orderId)).orderNumber;
    const id = await propose("propose_cancel_orders", { orders: [num] });
    await cancelOrder(asDb(db), admin, placed.orderId);
    expect(await stockOf(db, chips.id)).toBe(5);
    expect(outcomes(await confirm(id))).toEqual(["skipped"]);
    expect(await stockOf(db, chips.id)).toBe(5);
  });

  it("cancel_orders on a batch restores each order's stock and skips one that shipped meanwhile", async () => {
    const { chips } = await base();
    const a = await placeOrder(db, [{ productId: chips.id, quantity: 1 }]);
    const b = await placeOrder(db, [{ productId: chips.id, quantity: 2 }]);
    const nums = await Promise.all([a, b].map(async (x) => (await getOrder(db, x.orderId)).orderNumber));
    const id = await propose("propose_cancel_orders", { orders: nums });
    await db.update(orders).set({ status: "shipped" }).where(eq(orders.id, b.orderId));
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["applied", "skipped"]);
    expect(await stockOf(db, chips.id)).toBe(3); // 5 - 1 - 2 + 1 (only order a restored)
  });

  it("the COD tool rechecks the payment method at execution", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_cod_payment_status", { orders: [o.orderNumber], paymentStatus: "paid" });
    await setOrder(o.id, { paymentMethod: "maya" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed"]);
    expect(r.results[0].message).toMatch(/cash-on-delivery/i);
    expect((await getOrder(db, o.id)).paymentStatus).toBe("unpaid");
  });

  it("an illegal order transition at execution is never applied (order cancelled meanwhile)", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await setOrder(o.id, { status: "cancelled" });
    const r = await confirm(id);
    expect(outcomes(r)).not.toContain("applied");
    expect((await getOrder(db, o.id)).status).toBe("cancelled");
  });

  it("create_category whose name was taken after proposing fails that row and creates no duplicate", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    await insertCategory(db, { name: "Candy", slug: "candy" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed"]);
    expect(r.results[0].message).toMatch(/already/i);
    expect(await db.select().from(categories)).toHaveLength(1);
  });

  it("create_product whose slug was taken after proposing fails that row", async () => {
    await base();
    const id = await propose("propose_create_product", { name: "Gum", slug: "gum", price: 1, stock: 1, categorySlug: "snacks" });
    await insertProduct(db, { slug: "gum", name: "Other Gum" });
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed"]);
    expect(await db.select().from(products).where(eq(products.name, "Gum"))).toHaveLength(0);
  });

  it("create_product into a category that was archived after proposing is not created", async () => {
    const { snacks } = await base();
    const id = await propose("propose_create_product", { name: "Gum", price: 1, stock: 1, categorySlug: "snacks" });
    await setCategory(snacks.id, { status: "archived" });
    await db.update(products).set({ status: "archived" }).where(eq(products.categoryId, snacks.id));
    const r = await confirm(id);
    expect(outcomes(r)).toEqual(["failed"]);
    expect(await db.select().from(products).where(eq(products.name, "Gum"))).toHaveLength(0);
  });

  it("archiving a category that still has live products fails that row (CAT-06), nothing changes", async () => {
    const { snacks } = await base();
    const r = await confirm(await propose("propose_set_category_status", { category: "snacks", status: "archived" }));
    expect(outcomes(r)).toEqual(["failed"]);
    expect(r.results[0].message).toBeTruthy();
    expect((await categoryRow(snacks.id)).status).toBe("active");
  });

  it("un-archiving a product into an archived category fails that row (CAT-06)", async () => {
    const { chips, snacks } = await base();
    await setProduct(chips.id, { status: "archived" });
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "active" });
    await setCategory(snacks.id, { status: "archived" });
    const r = await confirm(id);
    expect(outcomes(r)).not.toContain("applied");
    expect((await productRow(chips.id)).status).toBe("archived");
  });
});

// ------------------------------------------------------------- cache hooks

describe("cache hooks (run only for applied rows, never fail a row)", () => {
  it("categories", async () => {
    await base();
    const h = spyHooks();
    await confirm(await propose("propose_create_category", { name: "Candy" }), undefined, h);
    await confirm(await propose("propose_set_category_status", { category: "drinks", status: "inactive" }), undefined, h);
    expect(h.categoriesChanged).toHaveBeenCalledTimes(2);
    expect(h.productsChanged).not.toHaveBeenCalled();
  });

  it("products receive the affected slugs (old and new for an update, the new slug for a create)", async () => {
    await base();
    const h = spyHooks();
    await confirm(await propose("propose_update_product", { items: [{ product: "chips", price: 11 }] }), undefined, h);
    expect(h.productsChanged).toHaveBeenLastCalledWith(["chips", "chips"]);
    await confirm(await propose("propose_create_product", { name: "Gum", price: 1, stock: 1, categorySlug: "snacks" }), undefined, h);
    expect(h.productsChanged).toHaveBeenLastCalledWith(["gum"]);
    await confirm(await propose("propose_set_product_status", { products: ["soda"], status: "inactive" }), undefined, h);
    expect(h.productsChanged).toHaveBeenLastCalledWith(["soda", "soda"]);
    expect(h.productsChanged).toHaveBeenCalledTimes(3);
  });

  it("orders: orderChanged for status and payment, orderCancelled with the cancel result", async () => {
    const { chips } = await base();
    const h = spyHooks();
    const o1 = await bareOrder(db);
    const o2 = await bareOrder(db);
    await confirm(await propose("propose_set_order_status", { orders: [o1.orderNumber], status: "processing" }), undefined, h);
    await confirm(await propose("propose_set_cod_payment_status", { orders: [o2.orderNumber], paymentStatus: "paid" }), undefined, h);
    expect(h.orderChanged.mock.calls.map((c) => c[0])).toEqual([o1.id, o2.id]);
    expect(h.orderCancelled).not.toHaveBeenCalled();

    const placed = await placeOrder(db, [{ productId: chips.id, quantity: 1 }]);
    const num = (await getOrder(db, placed.orderId)).orderNumber;
    await confirm(await propose("propose_cancel_orders", { orders: [num] }), undefined, h);
    expect(h.orderCancelled).toHaveBeenCalledTimes(1);
    expect(h.orderCancelled.mock.calls[0][0]).toBe(placed.orderId);
    expect(h.orderCancelled.mock.calls[0][1]).toMatchObject({ changed: true, stockRestored: true });
  });

  it("skipped, failed and excluded rows run no hook", async () => {
    const o1 = await bareOrder(db);
    const o2 = await bareOrder(db);
    const h = spyHooks();
    const id = await propose("propose_set_order_status", { orders: [o1.orderNumber, o2.orderNumber], status: "processing" });
    await setOrder(o1.id, { status: "processing" });
    await confirm(id, ["r2"], h);
    expect(h.orderChanged).not.toHaveBeenCalled();
  });

  it("a hook that throws (or rejects) does not turn an applied row into a failed one", async () => {
    await base();
    const o = await bareOrder(db);
    const boom: ConfirmHooks = {
      productsChanged: () => {
        throw new Error("cache down");
      },
      categoriesChanged: async () => {
        throw new Error("cache down");
      },
      orderChanged: () => {
        throw new Error("cache down");
      },
      orderCancelled: async () => Promise.reject(new Error("cache down")),
    };
    const r1 = await confirm(await propose("propose_update_product", { items: [{ product: "chips", price: 11 }] }), undefined, boom);
    const r2 = await confirm(await propose("propose_create_category", { name: "Candy" }), undefined, boom);
    const r3 = await confirm(await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" }), undefined, boom);
    const r4 = await confirm(await propose("propose_cancel_orders", { orders: [o.orderNumber] }), undefined, boom).catch((e) => e);
    expect(outcomes(r1)).toEqual(["applied"]);
    expect(outcomes(r2)).toEqual(["applied"]);
    expect(outcomes(r3)).toEqual(["applied"]);
    // processing -> cancelled is allowed
    expect(outcomes(r4)).toEqual(["applied"]);
    expect((await getOrder(db, o.id)).status).toBe("cancelled");
    expect((await db.select().from(products).where(eq(products.slug, "chips")))[0].amount).toBe("11.00");
  });
});
