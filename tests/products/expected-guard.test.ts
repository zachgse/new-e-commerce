// Optional `expected` stale-state guard on the admin product service (D14, AI-11).
// Compared under a FOR UPDATE row lock in the writing transaction.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { products } from "@/lib/db/schema";
import { setProductStatus, updateProduct } from "@/features/products/admin/service";
import { ConflictError } from "@/lib/errors";
import type { AppUser } from "@/lib/auth/session";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";
import { mkAdmin } from "../helpers/assistant";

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

const row = async (id: string) => (await db.select().from(products).where(eq(products.id, id)))[0];
const form = (p: typeof products.$inferSelect, over: Record<string, string> = {}) => ({
  name: p.name,
  slug: p.slug,
  description: "",
  categoryId: p.categoryId,
  stock: String(p.stock),
  amount: p.amount,
  status: p.status,
  ...over,
});
const deps = (expected?: object) => ({ db: asDb(db), ...(expected ? { expected } : {}) }) as never;

describe("updateProduct expected", () => {
  it("absent: old behaviour", async () => {
    const p = await insertProduct(db, { name: "Orig", amount: "10.00", stock: 5 });
    await updateProduct(admin, p.id, form(p, { name: "New", amount: "11" }), null, deps());
    expect(await row(p.id)).toMatchObject({ name: "New", amount: "11.00" });
  });

  it("matching expected applies", async () => {
    const p = await insertProduct(db, { name: "Orig", amount: "10.00", stock: 5 });
    await updateProduct(admin, p.id, form(p, { name: "New" }), null, deps({ status: "active", amount: "10.00", categoryId: p.categoryId, stock: 5 }));
    expect((await row(p.id)).name).toBe("New");
  });

  it.each([
    ["status", { status: "inactive" }, { status: "active" }],
    ["price", { amount: "15.00" }, { amount: "10.00" }],
    ["stock", { stock: 2 }, { stock: 5 }],
  ])("mismatched %s: ConflictError and nothing written", async (_label, concurrent, expected) => {
    const p = await insertProduct(db, { name: "Orig", amount: "10.00", stock: 5 });
    await db.update(products).set(concurrent as never).where(eq(products.id, p.id));
    const before = await row(p.id);
    const err = await rejection(updateProduct(admin, p.id, form(before, { name: "New" }), null, deps(expected)));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/changed since proposed/i);
    expect(await row(p.id)).toMatchObject({ name: "Orig", ...(concurrent as object) });
  });

  it("mismatched category: ConflictError and nothing written", async () => {
    const p = await insertProduct(db, { name: "Orig" });
    const other = await insertCategory(db, { name: "Other", slug: "other" });
    await db.update(products).set({ categoryId: other.id }).where(eq(products.id, p.id));
    const err = await rejection(
      updateProduct(admin, p.id, form(p, { name: "New", categoryId: other.id }), null, deps({ categoryId: p.categoryId })),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(p.id)).name).toBe("Orig");
  });

  it("with expected.status the status column is not rewritten (a status change after the read is not clobbered)", async () => {
    const p = await insertProduct(db, { name: "Orig", stock: 5 });
    // The caller read `p` (active) and expects active. Nothing changes status in between here,
    // so this checks the write keeps the locked row's status.
    await updateProduct(admin, p.id, form(p, { name: "New" }), null, deps({ status: "active" }));
    expect(await row(p.id)).toMatchObject({ name: "New", status: "active" });
  });
});

describe("setProductStatus expected", () => {
  it("absent: old behaviour", async () => {
    const p = await insertProduct(db);
    await setProductStatus(admin, p.id, "inactive", deps());
    expect((await row(p.id)).status).toBe("inactive");
  });

  it("matching expected applies (activate and archive paths)", async () => {
    const p = await insertProduct(db);
    await setProductStatus(admin, p.id, "inactive", deps({ status: "active" }));
    await setProductStatus(admin, p.id, "archived", deps({ status: "inactive" }));
    expect((await row(p.id)).status).toBe("archived");
  });

  it("mismatched on the activate/deactivate path: ConflictError, status unchanged", async () => {
    const p = await insertProduct(db, { status: "archived" });
    const err = await rejection(setProductStatus(admin, p.id, "inactive", deps({ status: "active" })));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(p.id)).status).toBe("archived");
  });

  it("mismatched on the archive path: ConflictError, status unchanged", async () => {
    const p = await insertProduct(db, { status: "inactive" });
    const err = await rejection(setProductStatus(admin, p.id, "archived", deps({ status: "active" })));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(p.id)).status).toBe("inactive");
  });
});

describe("updateProduct expected name / description / slug (AI-11)", () => {
  it.each([
    ["name", { name: "Renamed" }, { name: "Orig" }],
    ["slug", { slug: "renamed-slug" }, { slug: "orig-slug" }],
    ["description", { description: "changed" }, { description: "" }],
  ])("mismatched %s: ConflictError and nothing written", async (_l, concurrent, expected) => {
    const p = await insertProduct(db, { name: "Orig", slug: "orig-slug", amount: "10.00" });
    await db.update(products).set(concurrent as never).where(eq(products.id, p.id));
    const before = await row(p.id);
    const err = await rejection(updateProduct(admin, p.id, form(before, { amount: "11" }), null, deps(expected)));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(p.id)).amount).toBe("10.00");
  });

  it("a null description compares as the empty string, both ways", async () => {
    const p = await insertProduct(db, { name: "Orig", description: null });
    await updateProduct(admin, p.id, form(p, { amount: "11" }), null, deps({ description: "" }));
    expect((await row(p.id)).amount).toBe("11.00");
    const err = await rejection(updateProduct(admin, p.id, form(await row(p.id), { amount: "12" }), null, deps({ description: "x" })));
    expect(err).toBeInstanceOf(ConflictError);
  });

  it("matching name, slug and description apply", async () => {
    const p = await insertProduct(db, { name: "Orig", slug: "orig-slug", description: "d" });
    await updateProduct(admin, p.id, form(p, { amount: "11", description: "d" }), null, deps({ name: "Orig", slug: "orig-slug", description: "d" }));
    expect((await row(p.id)).amount).toBe("11.00");
  });
});
