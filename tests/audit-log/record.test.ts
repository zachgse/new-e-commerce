// Admin audit log recording (D15, AUDIT-01, AUDIT-02, AUDIT-05): one entry per
// effective admin write, written in the same transaction, never for no-ops,
// customers or the system, and never with sensitive data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories, orders, products, users } from "@/lib/db/schema";
import type { AppUser } from "@/lib/auth/session";
import type { StorageAdapter, StorageFile } from "@/lib/storage/types";
import { createProduct, setProductStatus, updateProduct } from "@/features/products/admin/service";
import { createCategory, setCategoryStatus, updateCategory } from "@/features/categories/service";
import { cancelOrder, createOrder, updateOrderStatus, updatePaymentStatus } from "@/features/orders/services/order-service";
import { changeUserRole, changeUserStatus } from "@/features/users/service";
import { recordAdminAudit } from "@/features/audit-log/service";
import { cancelProposal, confirmProposal } from "@/features/admin-assistant/proposal-service";
import { runProposalTool } from "@/features/admin-assistant/proposal-tools";
import { insertCategory, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf, orderInput, rejection, stockOf } from "../helpers/orders";
import { bareOrder, mkAdmin, noopHooks, placeOrder, proposalById } from "../helpers/assistant";
import { auditActions, auditRows, breakAuditInserts, repairAuditInserts } from "../helpers/audit";

vi.mock("@/lib/db/client", () => ({ db: undefined }));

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
afterEach(async () => {
  await repairAuditInserts(db);
});

class FakeStorage implements StorageAdapter {
  async save(file: StorageFile) {
    void file;
    const rel = `products/${randomUUID()}.png`;
    return { url: `/media/${rel}`, path: rel };
  }
  async delete() {}
  pathFromUrl(url: string) {
    return url.startsWith("/media/") ? url.slice("/media/".length) : null;
  }
}
const PNG = (() => {
  const b = new Uint8Array(32);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
})();
const png = () => new File([PNG as BlobPart], "a.png", { type: "image/png" });

const d = () => ({ db: asDb(db), storage: new FakeStorage() });
const dd = () => ({ db: asDb(db) });

const productForm = (categoryId: string, over: Record<string, string> = {}) => ({
  name: "Blue Mug",
  slug: "",
  description: "A mug",
  categoryId,
  stock: "5",
  amount: "12.50",
  status: "active",
  ...over,
});
const categoryForm = (over: Record<string, string> = {}) => ({
  name: "Snacks",
  slug: "",
  description: "Tasty",
  status: "active",
  ...over,
});

// ------------------------------------------------------------- products

describe("product audit entries (AUDIT-01, AUDIT-03)", () => {
  it("create: one entry, every change has from null, no price/stock leaks beyond the fields", async () => {
    const cat = await insertCategory(db, { name: "Kitchen", slug: "kitchen" });
    const { product } = await createProduct(admin, productForm(cat.id), null, d());
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "product.create",
      entityType: "product",
      entityId: product.id,
      entityLabel: "Blue Mug",
      actorId: admin.id,
      actorEmail: admin.email,
      source: "form",
      proposalId: null,
    });
    const ch = rows[0].changes!;
    for (const c of Object.values(ch)) expect(c.from).toBeNull();
    expect(ch.name.to).toBe("Blue Mug");
    expect(ch.category.to).toBe("Kitchen");
    expect(ch.amount.to).toBe("12.50");
    expect(ch.stock.to).toBe(5);
    expect(ch.status.to).toBe("active");
  });

  it("update: changes hold only the fields that changed", async () => {
    const cat = await insertCategory(db);
    const p = await insertProduct(db, { name: "Mug", slug: "mug", categoryId: cat.id, amount: "10.00", stock: 5, description: "d" });
    await updateProduct(admin, p.id, productForm(cat.id, { name: "Mug", slug: "mug", description: "d", amount: "15.00", stock: "5" }), null, d());
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("product.update");
    expect(rows[0].changes).toEqual({ amount: { from: "10.00", to: "15.00" } });
    expect(rows[0].metadata).toBeNull();
  });

  it("update with an empty diff writes no entry", async () => {
    const cat = await insertCategory(db);
    const p = await insertProduct(db, { name: "Mug", slug: "mug", categoryId: cat.id, amount: "10.00", stock: 5, description: "d" });
    await updateProduct(admin, p.id, productForm(cat.id, { name: "Mug", slug: "mug", description: "d", amount: "10.00", stock: "5" }), null, d());
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("image replacement sets metadata imageReplaced and stores no URL", async () => {
    const cat = await insertCategory(db);
    const p = await insertProduct(db, { name: "Mug", slug: "mug", categoryId: cat.id, amount: "10.00", stock: 5, description: "d" });
    await updateProduct(admin, p.id, productForm(cat.id, { name: "Mug", slug: "mug", description: "d", amount: "10.00", stock: "5" }), png(), d());
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].metadata).toEqual({ imageReplaced: true });
    expect(JSON.stringify(rows[0])).not.toMatch(/\/media\/|products\/.*\.png/);
  });

  it("create with an image does not store the URL either", async () => {
    const cat = await insertCategory(db);
    await createProduct(admin, productForm(cat.id), png(), d());
    const [row] = await auditRows(db);
    expect(row.metadata).toEqual({ imageUploaded: true });
    expect(JSON.stringify(row)).not.toMatch(/\/media\//);
  });

  it("a category move records category names", async () => {
    const a = await insertCategory(db, { name: "A", slug: "a" });
    const b = await insertCategory(db, { name: "B", slug: "b" });
    const p = await insertProduct(db, { name: "Mug", slug: "mug", categoryId: a.id, amount: "10.00", stock: 5, description: "d" });
    await updateProduct(admin, p.id, productForm(b.id, { name: "Mug", slug: "mug", description: "d", amount: "10.00", stock: "5" }), null, d());
    expect((await auditRows(db))[0].changes).toEqual({ category: { from: "A", to: "B" } });
  });

  it.each(["inactive", "archived"] as const)("status change to %s: one status_change entry", async (to) => {
    const p = await insertProduct(db, { name: "Mug" });
    await setProductStatus(admin, p.id, to, dd());
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "product.status_change",
      entityId: p.id,
      entityLabel: "Mug",
      changes: { status: { from: "active", to } },
    });
  });

  it.each(["active", "archived"] as const)("re-requesting the current status (%s) writes no entry", async (cur) => {
    const p = await insertProduct(db, { status: cur });
    await setProductStatus(admin, p.id, cur, dd());
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("a rejected write (validation) leaves no entry", async () => {
    const cat = await insertCategory(db);
    await rejection(createProduct(admin, productForm(cat.id, { stock: "-1" }), null, d()));
    expect(await auditRows(db)).toHaveLength(0);
  });
});

// ------------------------------------------------------------ categories

describe("category audit entries (AUDIT-01)", () => {
  it("create / update / status change", async () => {
    const { category } = await createCategory(admin, categoryForm(), dd());
    await updateCategory(admin, category.id, categoryForm({ description: "Crunchy" }), dd());
    await setCategoryStatus(admin, category.id, "archived", dd());
    const rows = await auditRows(db);
    expect(rows.map((r) => r.action)).toEqual(["category.create", "category.update", "category.status_change"]);
    expect(rows.every((r) => r.entityType === "category" && r.entityId === category.id && r.entityLabel === "Snacks")).toBe(true);
    for (const c of Object.values(rows[0].changes!)) expect(c.from).toBeNull();
    expect(rows[1].changes).toEqual({ description: { from: "Tasty", to: "Crunchy" } });
    expect(rows[2].changes).toEqual({ status: { from: "active", to: "archived" } });
  });

  it("an update with an empty diff and a same-status re-request write no entry", async () => {
    const { category } = await createCategory(admin, categoryForm(), dd());
    await updateCategory(admin, category.id, categoryForm(), dd());
    await setCategoryStatus(admin, category.id, "active", dd());
    expect(await auditActions(db)).toEqual(["category.create"]);
  });
});

// ---------------------------------------------------------------- orders

describe("order audit entries (AUDIT-01)", () => {
  async function placed() {
    const product = await insertProduct(db, { stock: 10, amount: "10.00" });
    const o = await placeOrder(db, [{ productId: product.id, quantity: 3 }]);
    return { product, ...o };
  }

  it("status change records from/to, note and the order number", async () => {
    const o = await bareOrder(db);
    await updateOrderStatus(asDb(db), admin, o.id, "processing", "  packing  ");
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "order.status_change",
      entityType: "order",
      entityId: o.id,
      entityLabel: o.orderNumber,
      changes: { status: { from: "pending", to: "processing" } },
      metadata: { note: "packing" },
      source: "form",
    });
  });

  it("admin cancel records status, reason and stockRestored; a second cancel adds nothing", async () => {
    const s = await placed();
    await cancelOrder(asDb(db), admin, s.orderId, { reason: "Out of courier coverage" });
    await cancelOrder(asDb(db), admin, s.orderId, { reason: "again" });
    await updateOrderStatus(asDb(db), admin, s.orderId, "cancelled");
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "order.cancel",
      entityId: s.orderId,
      changes: { status: { from: "pending", to: "cancelled" } },
      metadata: { reason: "Out of courier coverage", stockRestored: true },
    });
  });

  it("cancel through updateOrderStatus is logged once as order.cancel", async () => {
    const o = await bareOrder(db);
    await updateOrderStatus(asDb(db), admin, o.id, "cancelled");
    expect(await auditActions(db)).toEqual(["order.cancel"]);
  });

  it("payment status change", async () => {
    const o = await bareOrder(db);
    await updatePaymentStatus(asDb(db), admin, o.id, "paid");
    const [row] = await auditRows(db);
    expect(row).toMatchObject({
      action: "order.payment_status_change",
      entityLabel: o.orderNumber,
      changes: { paymentStatus: { from: "unpaid", to: "paid" } },
    });
  });

  it("no entry for no-op status / payment re-requests", async () => {
    const o = await bareOrder(db);
    expect(await updateOrderStatus(asDb(db), admin, o.id, "pending")).toMatchObject({ changed: false });
    expect(await updatePaymentStatus(asDb(db), admin, o.id, "unpaid")).toMatchObject({ changed: false });
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("an illegal transition leaves no entry", async () => {
    const o = await bareOrder(db, { status: "delivered" });
    await rejection(updateOrderStatus(asDb(db), admin, o.id, "pending"));
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("no entry for customer createOrder or customer cancel", async () => {
    const customer = await insertUser(db);
    const product = await insertProduct(db, { stock: 5 });
    const r = await createOrder(asDb(db), customer, orderInput([{ productId: product.id, quantity: 1 }]), { shippingFeeCents: 0 });
    await cancelOrder(asDb(db), { id: customer.id, role: "customer", status: customer.status }, r.orderId);
    expect((await getOrder(db, r.orderId)).status).toBe("cancelled");
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("order entries hold no customer email, phone or address (AUDIT-05)", async () => {
    const s = await placed();
    await updateOrderStatus(asDb(db), admin, s.orderId, "processing", "note");
    await updatePaymentStatus(asDb(db), admin, s.orderId, "paid");
    await cancelOrder(asDb(db), admin, s.orderId, { reason: "r" });
    const rows = await auditRows(db);
    expect(rows).toHaveLength(3);
    const blob = JSON.stringify(rows);
    expect(blob).not.toMatch(/juan@example\.com|0917|Rizal|Dela Cruz/i);
  });
});

// ----------------------------------------------------------------- users

describe("user audit entries (AUDIT-01)", () => {
  it("role change", async () => {
    const target = await insertUser(db, { email: "t@example.com" });
    await changeUserRole(admin, target.id, "admin", dd());
    const [row] = await auditRows(db);
    expect(row).toMatchObject({
      action: "user.role_change",
      entityType: "user",
      entityId: target.id,
      entityLabel: "t@example.com",
      changes: { role: { from: "customer", to: "admin" } },
    });
  });

  it("status change; deactivation records sessionsRevoked", async () => {
    const target = await insertUser(db);
    await changeUserStatus(admin, target.id, "inactive", dd());
    await changeUserStatus(admin, target.id, "active", dd());
    const rows = await auditRows(db);
    expect(rows.map((r) => r.action)).toEqual(["user.status_change", "user.status_change"]);
    expect(rows[0].changes).toEqual({ status: { from: "active", to: "inactive" } });
    expect(rows[0].metadata).toEqual({ sessionsRevoked: true });
    expect(rows[1].changes).toEqual({ status: { from: "inactive", to: "active" } });
    expect(rows[1].metadata).toBeNull();
  });

  it("no entry for a no-op (changed: false) or a refused change", async () => {
    const target = await insertUser(db);
    expect(await changeUserRole(admin, target.id, "customer", dd())).toEqual({ changed: false });
    await rejection(changeUserRole(admin, admin.id, "customer", dd())); // self change
    expect(await auditRows(db)).toHaveLength(0);
  });
});

// ------------------------------------------------- Maya / system actors

describe("system actors are never logged (AUDIT-01)", () => {
  it("Maya reconciliation: paid, failed (cancel + restock) and expired (cancel + restock)", async () => {
    const { reconcileMayaPayment } = await import("@/features/orders/services/order-service");
    const mk = async (suffix: string) => {
      const customer = await insertUser(db);
      const product = await insertProduct(db, { amount: "50.00", stock: 10 });
      const r = await createOrder(asDb(db), customer, orderInput([{ productId: product.id, quantity: 2 }], { paymentMethod: "maya" }), { shippingFeeCents: 0 });
      await db.update(orders).set({ mayaCheckoutId: `co_audit_${suffix}` }).where(eq(orders.id, r.orderId));
      return { orderId: r.orderId, product };
    };
    const provider = (state: unknown) => ({
      name: "maya" as const,
      createCheckoutSession: vi.fn(),
      getPaymentState: vi.fn(async () => state),
      getPaymentReference: vi.fn(),
      getCheckout: vi.fn(),
    });
    const a = await mk("a");
    const b = await mk("b");
    const c = await mk("c");
    const paid = await reconcileMayaPayment(asDb(db), a.orderId, provider({ status: "paid", amountCents: 10000, currency: "PHP" }) as never);
    expect(paid.outcome).toBe("paid");
    const failed = await reconcileMayaPayment(asDb(db), b.orderId, provider({ status: "failed" }) as never);
    expect(failed).toMatchObject({ outcome: "failed", changed: true, stockRestored: true });
    const expired = await reconcileMayaPayment(asDb(db), c.orderId, provider({ status: "expired" }) as never);
    expect(expired).toMatchObject({ outcome: "expired", changed: true, stockRestored: true });
    expect(await auditRows(db)).toHaveLength(0);
  });
});

// ----------------------------------------------------------- AUDIT-02

describe("the entry rolls back with the write (AUDIT-02)", () => {
  it("product create / update / status", async () => {
    const cat = await insertCategory(db);
    const p = await insertProduct(db, { name: "Mug", slug: "mug", categoryId: cat.id, amount: "10.00", stock: 5, description: "d" });
    await breakAuditInserts(db);
    await rejection(createProduct(admin, productForm(cat.id, { name: "New", slug: "new" }), null, d()));
    await rejection(updateProduct(admin, p.id, productForm(cat.id, { name: "Mug", slug: "mug", description: "d", amount: "99.00", stock: "5" }), null, d()));
    await rejection(setProductStatus(admin, p.id, "archived", dd()));
    await rejection(setProductStatus(admin, p.id, "inactive", dd()));
    const all = await db.select().from(products);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ amount: "10.00", status: "active" });
  });

  it("category create / update / status", async () => {
    const { category } = await createCategory(admin, categoryForm(), dd());
    await db.execute(sql`truncate admin_audit_logs`);
    await breakAuditInserts(db);
    await rejection(createCategory(admin, categoryForm({ name: "Other" }), dd()));
    await rejection(updateCategory(admin, category.id, categoryForm({ description: "changed" }), dd()));
    await rejection(setCategoryStatus(admin, category.id, "archived", dd()));
    const all = await db.select().from(categories);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ description: "Tasty", status: "active" });
  });

  it("order status, payment status and cancel (stock stays deducted)", async () => {
    const product = await insertProduct(db, { stock: 10 });
    const s = await placeOrder(db, [{ productId: product.id, quantity: 3 }]);
    const historyBefore = (await historyOf(db, s.orderId)).length;
    await breakAuditInserts(db);
    await rejection(updateOrderStatus(asDb(db), admin, s.orderId, "processing"));
    await rejection(updatePaymentStatus(asDb(db), admin, s.orderId, "paid"));
    await rejection(cancelOrder(asDb(db), admin, s.orderId, { reason: "x" }));
    const o = await getOrder(db, s.orderId);
    expect(o).toMatchObject({ status: "pending", paymentStatus: "unpaid", stockRestoredAt: null });
    expect(await stockOf(db, product.id)).toBe(7);
    expect(await historyOf(db, s.orderId)).toHaveLength(historyBefore);
  });

  it("user role and status (sessions survive)", async () => {
    const target = await insertUser(db);
    await breakAuditInserts(db);
    await rejection(changeUserRole(admin, target.id, "admin", dd()));
    await rejection(changeUserStatus(admin, target.id, "inactive", dd()));
    const [u] = await db.select().from(users).where(eq(users.id, target.id));
    expect(u).toMatchObject({ role: "customer", status: "active" });
  });

  it("proposal claim: a failing entry leaves the proposal unclaimed and runs nothing", async () => {
    const product = await insertProduct(db, { name: "Chips", slug: "chips" });
    const out = await runProposalTool(
      "propose_set_product_status",
      { products: ["chips"], status: "inactive" },
      { admin, db: asDb(db), requestText: "t" },
    );
    const id = out.proposal!.id;
    await breakAuditInserts(db);
    await rejection(confirmProposal(asDb(db), admin, { id }, noopHooks()));
    expect((await proposalById(db, id)).status).toBe("proposed");
    expect((await db.select().from(products).where(eq(products.id, product.id)))[0].status).toBe("active");
  });

  it("proposal cancel: a failing entry leaves the proposal proposed", async () => {
    await insertProduct(db, { name: "Chips", slug: "chips" });
    const out = await runProposalTool(
      "propose_set_product_status",
      { products: ["chips"], status: "inactive" },
      { admin, db: asDb(db), requestText: "t" },
    );
    const id = out.proposal!.id;
    await breakAuditInserts(db);
    await rejection(cancelProposal(asDb(db), admin, id));
    expect((await proposalById(db, id)).status).toBe("proposed");
  });
});

// ------------------------------------------------ assistant proposals

describe("assistant source (D15)", () => {
  async function propose(name: string, args: unknown) {
    const out = await runProposalTool(name, args, { admin, db: asDb(db), requestText: "t" });
    if (!out.proposal) throw new Error(JSON.stringify(out.model));
    return out.proposal.id;
  }

  it("confirm writes assistant_proposal.confirm plus row entries, all source assistant with the proposal id", async () => {
    const chips = await insertProduct(db, { name: "Chips", slug: "chips" });
    const o = await bareOrder(db);
    const pid = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    const oid = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await confirmProposal(asDb(db), admin, { id: pid }, noopHooks());
    await confirmProposal(asDb(db), admin, { id: oid }, noopHooks());
    const rows = await auditRows(db);
    expect(rows.map((r) => r.action).sort()).toEqual(
      ["assistant_proposal.confirm", "assistant_proposal.confirm", "order.status_change", "product.status_change"].sort(),
    );
    const byAction = (a: string) => rows.find((r) => r.action === a)!;
    expect(byAction("product.status_change")).toMatchObject({ source: "assistant", proposalId: pid, entityId: chips.id });
    expect(byAction("order.status_change")).toMatchObject({ source: "assistant", proposalId: oid, entityId: o.id });
    const confirms = rows.filter((r) => r.action === "assistant_proposal.confirm");
    expect(confirms.map((r) => r.entityId).sort()).toEqual([pid, oid].sort());
    for (const c of confirms) {
      expect(c).toMatchObject({ entityType: "assistant_proposal", source: "assistant", proposalId: c.entityId });
      expect(c.changes).toEqual({ status: { from: "proposed", to: "executing" } });
      expect(c.actorId).toBe(admin.id);
    }
  });

  it("cancel writes one assistant_proposal.cancel entry; a repeated cancel adds none", async () => {
    await insertProduct(db, { name: "Chips", slug: "chips" });
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await cancelProposal(asDb(db), admin, id);
    await cancelProposal(asDb(db), admin, id);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "assistant_proposal.cancel",
      entityType: "assistant_proposal",
      entityId: id,
      source: "assistant",
      proposalId: id,
      changes: { status: { from: "proposed", to: "cancelled" } },
    });
  });

  it("a cancelled proposal that is never confirmed produces no row entries", async () => {
    await insertProduct(db, { name: "Chips", slug: "chips" });
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await cancelProposal(asDb(db), admin, id);
    expect(await auditActions(db)).toEqual(["assistant_proposal.cancel"]);
  });

  it("a skipped (stale) row writes no row entry", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, o.id));
    await confirmProposal(asDb(db), admin, { id }, noopHooks());
    expect(await auditActions(db)).toEqual(["assistant_proposal.confirm"]);
  });

  it("form paths give source form and a null proposal id", async () => {
    const o = await bareOrder(db);
    await updateOrderStatus(asDb(db), admin, o.id, "processing");
    const [row] = await auditRows(db);
    expect(row.source).toBe("form");
    expect(row.proposalId).toBeNull();
  });

  it("a cancel-order row confirmed through the assistant is source assistant", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_cancel_orders", { orders: [o.orderNumber] });
    await confirmProposal(asDb(db), admin, { id }, noopHooks());
    const cancel = (await auditRows(db)).find((r) => r.action === "order.cancel")!;
    expect(cancel).toMatchObject({ source: "assistant", proposalId: id });
  });
});

// ----------------------------------------------------------- AUDIT-05

describe("recordAdminAudit sanitising (AUDIT-05)", () => {
  const base = () => ({
    actor: { id: admin.id, email: admin.email },
    action: "product.update" as const,
    entityType: "product" as const,
    entityId: randomUUID(),
    entityLabel: "X",
  });

  it("drops sensitive keys from changes and metadata, whatever their case", async () => {
    await recordAdminAudit(asDb(db), {
      ...base(),
      changes: {
        name: { from: "a", to: "b" },
        password: { from: "x", to: "y" },
        newPassword: { from: "x", to: "y" },
        accessToken: { from: "x", to: "y" },
        apiSecret: { from: "x", to: "y" },
        shippingPhone: { from: "0917", to: "0918" },
        shippingAddress: { from: "1 St", to: "2 St" },
        PHONE: { from: "1", to: "2" },
      },
      metadata: { note: "ok", token: "abc", secretKey: "k", address: "somewhere" },
    });
    const [row] = await auditRows(db);
    expect(Object.keys(row.changes!)).toEqual(["name"]);
    expect(row.metadata).toEqual({ note: "ok" });
  });

  it("truncates long strings in changes, metadata and the label", async () => {
    const long = "x".repeat(2000);
    await recordAdminAudit(asDb(db), {
      ...base(),
      entityLabel: "L".repeat(400),
      changes: { description: { from: long, to: "short" } },
      metadata: { note: long },
    });
    const [row] = await auditRows(db);
    expect(row.entityLabel.length).toBeLessThanOrEqual(255);
    expect((row.changes!.description.from as string).length).toBeLessThanOrEqual(501);
    expect(row.changes!.description.to).toBe("short");
    expect((row.metadata!.note as string).length).toBeLessThanOrEqual(501);
  });

  it("only sensitive keys -> null changes (not an empty object)", async () => {
    await recordAdminAudit(asDb(db), { ...base(), changes: { password: { from: "a", to: "b" } } });
    expect((await auditRows(db))[0].changes).toBeNull();
  });

  it("an assistant entry without a proposal id is refused", async () => {
    const bad = { ...base(), audit: { source: "assistant" } } as never;
    await expect(recordAdminAudit(asDb(db), bad)).rejects.toThrow();
    expect(await auditRows(db)).toHaveLength(0);
  });
});
