// Admin product service (PROD-01..10, INV-01..03, AUTH-05, D10).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories, products } from "@/lib/db/schema";
import {
  createProduct,
  getAdminProduct,
  listAdminCategories,
  listAdminProducts,
  setProductStatus,
  updateProduct,
} from "@/features/products/admin/service";
import type { AdminProductQuery } from "@/features/products/admin/query";
import type { StorageAdapter, StorageFile } from "@/lib/storage/types";
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/lib/errors";
import { insertCategory, insertFixtureAdmin, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
let catId: string;
beforeEach(async () => {
  await truncateAll(db);
  await insertFixtureAdmin(db);
  catId = (await insertCategory(db, { name: "Kitchen", slug: "kitchen" })).id;
});

class FakeStorage implements StorageAdapter {
  files = new Map<string, Uint8Array>();
  deleted: string[] = [];
  async save(file: StorageFile) {
    const rel = `products/${randomUUID()}.png`;
    this.files.set(rel, file.bytes);
    return { url: `/media/${rel}`, path: rel };
  }
  async delete(p: string) {
    this.deleted.push(p);
    this.files.delete(p);
  }
  pathFromUrl(url: string) {
    return url.startsWith("/media/") ? url.slice("/media/".length) : null;
  }
}

const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "a@x.com",
  firstName: "",
  lastName: "",
  name: "",
  phone: null,
  role: "admin",
  status: "active",
  isAnonymous: false,
} as never;
const actorWith = (over: object) => ({ ...(admin as object), ...over }) as never;

const PNG = (() => {
  const b = new Uint8Array(32);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
})();
const png = (name = "a.png") => new File([PNG as BlobPart], name, { type: "image/png" });

const valid = (over: Record<string, string> = {}) => ({
  name: "Blue Mug",
  slug: "",
  description: "A mug",
  categoryId: catId,
  stock: "5",
  amount: "12.5",
  status: "active",
  ...over,
});

function deps(storage = new FakeStorage()) {
  return { db: asDb(db), storage };
}

const stockOf = async (id: string) =>
  (await db.select().from(products).where(eq(products.id, id)))[0];

describe("authorization on every entry point (AUTH-05)", () => {
  const bad: [string, unknown][] = [
    ["anonymous (no actor)", null],
    ["customer", actorWith({ role: "customer" })],
    ["inactive admin", actorWith({ status: "inactive" })],
    ["anonymous guest user", actorWith({ isAnonymous: true })],
    ["system", { id: null, role: "system" }],
  ];

  it.each(bad)("%s is rejected and nothing is written", async (_n, actor) => {
    const p = await insertProduct(db, { name: "Keep", stock: 3 });
    const d = deps();
    const expected = actor === null ? UnauthorizedError : ForbiddenError;
    const a = actor as never;
    expect(await rejection(createProduct(a, valid(), null, d))).toBeInstanceOf(expected);
    expect(await rejection(updateProduct(a, p.id, valid({ name: "Hacked" }), null, d))).toBeInstanceOf(expected);
    expect(await rejection(setProductStatus(a, p.id, "archived", d))).toBeInstanceOf(expected);
    expect(await rejection(getAdminProduct(a, p.id, d))).toBeInstanceOf(expected);
    expect(
      await rejection(listAdminProducts(a, { page: 1, pageSize: 10, sort: "updated" } as AdminProductQuery, d)),
    ).toBeInstanceOf(expected);
    const row = await stockOf(p.id);
    expect(row).toMatchObject({ name: "Keep", status: "active", stock: 3 });
    expect(await db.select().from(products)).toHaveLength(1);
  });
});

describe("createProduct validation (PROD-04/05/06)", () => {
  const fieldCases: [string, Record<string, string>, string][] = [
    ["missing name", { name: "" }, "name"],
    ["whitespace name", { name: "   " }, "name"],
    ["name > 255", { name: "x".repeat(256) }, "name"],
    ["missing category", { categoryId: "" }, "categoryId"],
    ["malformed category id", { categoryId: "not-a-uuid" }, "categoryId"],
    ["unknown category id", { categoryId: "33333333-3333-4333-8333-333333333333" }, "categoryId"],
    ["missing stock", { stock: "" }, "stock"],
    ["negative stock", { stock: "-1" }, "stock"],
    ["fractional stock", { stock: "1.5" }, "stock"],
    ["non-numeric stock", { stock: "abc" }, "stock"],
    ["stock above int max", { stock: "2147483648" }, "stock"],
    ["missing price", { amount: "" }, "amount"],
    ["negative price", { amount: "-1" }, "amount"],
    ["3-decimal price", { amount: "1.234" }, "amount"],
    ["non-numeric price", { amount: "free" }, "amount"],
    ["invalid status", { status: "deleted" }, "status"],
    ["missing status", { status: "" }, "status"],
    ["invalid slug (uppercase handled, spaces not)", { slug: "has space" }, "slug"],
    ["invalid slug (double hyphen)", { slug: "a--b" }, "slug"],
    ["description > 5000", { description: "d".repeat(5001) }, "description"],
  ];

  it.each(fieldCases)("%s -> fieldErrors.%s and nothing saved", async (_n, over, field) => {
    const e = (await rejection(createProduct(admin, valid(over), null, deps()))) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(Object.keys(e.fieldErrors)).toContain(field);
    expect(await db.select().from(products)).toHaveLength(0);
  });

  it("reports several field errors at once", async () => {
    const e = (await rejection(
      createProduct(admin, valid({ name: "", stock: "-2", amount: "x" }), null, deps()),
    )) as ValidationError;
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["amount", "name", "stock"]);
  });

  it("accepts 0 stock and 0 price, normalizes price to 2 decimals", async () => {
    const { product } = await createProduct(admin, valid({ stock: "0", amount: "0" }), null, deps());
    expect(product).toMatchObject({ stock: 0, amount: "0.00", priceCents: 0 });
    const { product: p2 } = await createProduct(admin, valid({ name: "Other", amount: "12.5" }), null, deps());
    expect(p2.amount).toBe("12.50");
    expect(p2.priceCents).toBe(1250);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "name=x"],
    ["numbers instead of strings", { ...valid(), stock: 5, amount: 10 }],
  ])("garbage input (%s) is a validation error", async (_n, raw) => {
    expect(await rejection(createProduct(admin, raw, null, deps()))).toBeInstanceOf(ValidationError);
    expect(await db.select().from(products)).toHaveLength(0);
  });
});

describe("slugs (PROD-03)", () => {
  it("auto-generates a kebab-case slug from the name", async () => {
    const { product } = await createProduct(admin, valid({ name: "  Crème Brûlée Set! " }), null, deps());
    expect(product.slug).toBe("creme-brulee-set");
  });

  it("appends -2, -3 on collisions", async () => {
    const a = await createProduct(admin, valid({ name: "Mug" }), null, deps());
    const b = await createProduct(admin, valid({ name: "Mug" }), null, deps());
    const c = await createProduct(admin, valid({ name: "Mug" }), null, deps());
    expect([a.product.slug, b.product.slug, c.product.slug]).toEqual(["mug", "mug-2", "mug-3"]);
  });

  it("falls back to 'product' when the name has no usable characters", async () => {
    const { product } = await createProduct(admin, valid({ name: "!!!" }), null, deps());
    expect(product.slug).toBe("product");
  });

  it("explicit slug conflict -> fieldErrors.slug, nothing saved, upload not kept", async () => {
    await insertProduct(db, { slug: "taken" });
    const storage = new FakeStorage();
    const e = (await rejection(
      createProduct(admin, valid({ slug: "taken" }), png(), deps(storage)),
    )) as ValidationError;
    expect(e.fieldErrors.slug).toBeTruthy();
    expect(await db.select().from(products)).toHaveLength(1);
    expect(storage.files.size).toBe(0);
  });

  it("explicit slug is lower-cased and used verbatim (no suffix)", async () => {
    const { product } = await createProduct(admin, valid({ slug: "My-Slug" }), null, deps());
    expect(product.slug).toBe("my-slug");
  });

  it("update: changing to another product's slug -> fieldErrors.slug; keeping own slug is fine", async () => {
    await insertProduct(db, { slug: "other" });
    const mine = await insertProduct(db, { slug: "mine" });
    const e = (await rejection(
      updateProduct(admin, mine.id, valid({ slug: "other" }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.slug).toBeTruthy();
    const ok = await updateProduct(admin, mine.id, valid({ slug: "mine" }), null, deps());
    expect(ok.product.slug).toBe("mine");
  });

  it("update: blank slug keeps the existing slug and reports previousSlug", async () => {
    const mine = await insertProduct(db, { slug: "mine" });
    const r = await updateProduct(admin, mine.id, valid({ slug: "", name: "Renamed" }), null, deps());
    expect(r.product).toMatchObject({ slug: "mine", name: "Renamed" });
    expect(r.previousSlug).toBe("mine");
  });
});

describe("status changes and no hard delete (PROD-07)", () => {
  it("activate / deactivate / archive and back", async () => {
    const p = await insertProduct(db);
    for (const s of ["inactive", "archived", "active"] as const) {
      const r = await setProductStatus(admin, p.id, s, deps());
      expect(r.product.status).toBe(s);
      expect((await stockOf(p.id)).status).toBe(s);
    }
  });

  it("invalid status is rejected, unknown id is NotFound", async () => {
    const p = await insertProduct(db);
    const e = (await rejection(setProductStatus(admin, p.id, "deleted", deps()))) as ValidationError;
    expect(e.fieldErrors.status).toBeTruthy();
    expect((await stockOf(p.id)).status).toBe("active");
    expect(
      await rejection(setProductStatus(admin, "33333333-3333-4333-8333-333333333333", "archived", deps())),
    ).toBeInstanceOf(NotFoundError);
  });

  it("the service exposes no delete function", async () => {
    const mod = await import("@/features/products/admin/service");
    expect(Object.keys(mod).filter((k) => /delete|remove|destroy/i.test(k))).toEqual([]);
  });

  it("update on an unknown product is NotFound", async () => {
    expect(
      await rejection(updateProduct(admin, "33333333-3333-4333-8333-333333333333", valid(), null, deps())),
    ).toBeInstanceOf(NotFoundError);
  });

  it("update validates every field and saves nothing on failure", async () => {
    const p = await insertProduct(db, { name: "Keep", stock: 4 });
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ stock: "-1", amount: "abc" }), null, deps()),
    )) as ValidationError;
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["amount", "stock"]);
    expect(await stockOf(p.id)).toMatchObject({ name: "Keep", stock: 4 });
  });
});

describe("images (PROD-08, D10)", () => {
  it("create stores the upload and saves its /media/ URL", async () => {
    const storage = new FakeStorage();
    const { product } = await createProduct(admin, valid(), png(), deps(storage));
    expect(product.image).toMatch(/^\/media\/products\/[0-9a-f-]{36}\.png$/);
    expect(storage.files.size).toBe(1);
  });

  it("invalid upload (wrong type / too large) is rejected before touching storage or the DB", async () => {
    const storage = new FakeStorage();
    const svg = new File(["<svg/>"], "a.svg", { type: "image/svg+xml" });
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    const fake = new File([new TextEncoder().encode("not an image at all, just text")], "a.png", { type: "image/png" });
    for (const f of [svg, big, fake]) {
      const e = (await rejection(createProduct(admin, valid(), f, deps(storage)))) as ValidationError;
      expect(e.fieldErrors.image).toBeTruthy();
    }
    expect(storage.files.size).toBe(0);
    expect(await db.select().from(products)).toHaveLength(0);
  });

  it("replacing an upload deletes the old /media/ file after the DB update", async () => {
    const storage = new FakeStorage();
    const { product } = await createProduct(admin, valid(), png(), deps(storage));
    const oldPath = product.image!.slice("/media/".length);
    const r = await updateProduct(admin, product.id, valid({ stock: "5", expectedStock: "5" }), png("b.png"), deps(storage));
    expect(r.product.image).not.toBe(product.image);
    expect(storage.deleted).toEqual([oldPath]);
    expect(storage.files.has(oldPath)).toBe(false);
    expect(storage.files.size).toBe(1);
  });

  it("never deletes a /seed/ (or external) image when replaced", async () => {
    const storage = new FakeStorage();
    const p = await insertProduct(db, { image: "/seed/mug.jpg" });
    const q = await insertProduct(db, { image: "https://cdn.example.com/x.png" });
    await updateProduct(admin, p.id, valid(), png(), deps(storage));
    await updateProduct(admin, q.id, valid({ name: "Q" }), png(), deps(storage));
    expect(storage.deleted).toEqual([]);
    expect(storage.files.size).toBe(2);
  });

  it("update without a new file keeps the existing image and deletes nothing", async () => {
    const storage = new FakeStorage();
    const { product } = await createProduct(admin, valid(), png(), deps(storage));
    const r = await updateProduct(admin, product.id, valid({ name: "Renamed" }), null, deps(storage));
    expect(r.product.image).toBe(product.image);
    expect(storage.deleted).toEqual([]);
  });

  it("failed DB write on update deletes the NEW upload and keeps the old one", async () => {
    const storage = new FakeStorage();
    const { product } = await createProduct(admin, valid(), png(), deps(storage));
    const oldPath = product.image!.slice("/media/".length);
    const failing = new Proxy(asDb(db), {
      get(t, prop, r) {
        if (prop === "transaction") {
          return () => {
            throw new Error("boom");
          };
        }
        return Reflect.get(t, prop, r);
      },
    });
    const e = await rejection(
      updateProduct(admin, product.id, valid({ name: "X" }), png("c.png"), { db: failing, storage }),
    );
    expect(e.message).toBe("boom");
    expect(storage.files.has(oldPath)).toBe(true);
    expect(storage.files.size).toBe(1); // new upload cleaned up
    expect(storage.deleted).toHaveLength(1);
    expect(storage.deleted[0]).not.toBe(oldPath);
    expect((await stockOf(product.id)).image).toBe(product.image);
  });

  it("failed DB write on create deletes the new upload", async () => {
    const storage = new FakeStorage();
    const failing = new Proxy(asDb(db), {
      get(t, prop, r) {
        if (prop === "transaction") {
          return () => {
            throw new Error("boom");
          };
        }
        return Reflect.get(t, prop, r);
      },
    });
    await rejection(createProduct(admin, valid(), png(), { db: failing, storage }));
    expect(storage.files.size).toBe(0);
    expect(await db.select().from(products)).toHaveLength(0);
  });
});

describe("stale stock protection on edit (INV-01..03)", () => {
  async function loaded(stock = 5) {
    return insertProduct(db, { name: "Orig", stock, amount: "10.00" });
  }
  /** Simulates an order placed between loading and saving the form. */
  const concurrentOrder = (id: string, to: number) =>
    db.update(products).set({ stock: to }).where(eq(products.id, id));

  it("expectedStock mismatch with a changed stock -> fieldErrors.stock and NOTHING saved", async () => {
    const p = await loaded(5);
    await concurrentOrder(p.id, 3);
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ name: "New name", amount: "99", stock: "8", expectedStock: "5" }), null, deps()),
    )) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors.stock).toMatch(/3/);
    expect(await stockOf(p.id)).toMatchObject({ name: "Orig", amount: "10.00", stock: 3 });
  });

  it("a conflict does not delete the old image or keep the new upload", async () => {
    const storage = new FakeStorage();
    const { product } = await createProduct(admin, valid(), png(), deps(storage));
    await concurrentOrder(product.id, 1);
    await rejection(
      updateProduct(admin, product.id, valid({ stock: "9", expectedStock: "5" }), png("n.png"), deps(storage)),
    );
    expect(storage.files.size).toBe(1);
    expect(storage.files.has(product.image!.slice("/media/".length))).toBe(true);
  });

  it("matching expectedStock saves the new stock", async () => {
    const p = await loaded(5);
    const r = await updateProduct(admin, p.id, valid({ stock: "8", expectedStock: "5", name: "New" }), null, deps());
    expect(r.product).toMatchObject({ stock: 8, name: "New" });
  });

  it("stock field unchanged + other fields edited leaves a concurrently-decremented stock untouched", async () => {
    const p = await loaded(5);
    await concurrentOrder(p.id, 2);
    const r = await updateProduct(
      admin,
      p.id,
      valid({ name: "Renamed", amount: "20", stock: "5", expectedStock: "5" }),
      null,
      deps(),
    );
    expect(r.product).toMatchObject({ name: "Renamed", amount: "20.00", stock: 2 });
    expect((await stockOf(p.id)).stock).toBe(2);
  });

  it("missing expectedStock is the legacy overwrite", async () => {
    const p = await loaded(5);
    await concurrentOrder(p.id, 2);
    const r = await updateProduct(admin, p.id, valid({ stock: "9" }), null, deps());
    expect(r.product.stock).toBe(9);
  });

  it("garbage expectedStock is treated as absent (legacy), not as a crash", async () => {
    const p = await loaded(5);
    const r = await updateProduct(admin, p.id, valid({ stock: "7", expectedStock: "abc" }), null, deps());
    expect(r.product.stock).toBe(7);
  });

  it("deleted-while-editing is NotFound, not a stock message", async () => {
    const p = await loaded(5);
    await db.delete(products).where(eq(products.id, p.id));
    expect(
      await rejection(updateProduct(admin, p.id, valid({ stock: "9", expectedStock: "5" }), null, deps())),
    ).toBeInstanceOf(NotFoundError);
  });
});

describe("admin listing", () => {
  it("lists all statuses with filters", async () => {
    await insertProduct(db, { name: "Active one" });
    await insertProduct(db, { name: "Archived one", status: "archived" });
    const base = { page: 1, pageSize: 10, sort: "updated" } as AdminProductQuery;
    expect((await listAdminProducts(admin, base, deps())).total).toBe(2);
    const only = await listAdminProducts(admin, { ...base, status: "archived" }, deps());
    expect(only.items.map((i) => i.name)).toEqual(["Archived one"]);
    const search = await listAdminProducts(admin, { ...base, q: "100%" }, deps());
    expect(search.total).toBe(0); // LIKE wildcards are escaped
  });
});

describe("product <-> category (CAT-09, D9)", () => {
  const UNKNOWN = "33333333-3333-4333-8333-333333333333";
  const catOf = async (id: string) =>
    (await db.select({ c: products.categoryId }).from(products).where(eq(products.id, id)))[0].c;

  it("create: missing categoryId -> fieldErrors.categoryId", async () => {
    const raw = { ...valid() } as Record<string, unknown>;
    delete raw.categoryId;
    const e = (await rejection(createProduct(admin, raw, null, deps()))) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
    expect(await db.select().from(products)).toHaveLength(0);
  });

  it("create: unknown categoryId -> fieldErrors.categoryId", async () => {
    const e = (await rejection(
      createProduct(admin, valid({ categoryId: UNKNOWN }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
    expect(await db.select().from(products)).toHaveLength(0);
  });

  it.each(["inactive", "archived"])("create: a %s category is rejected", async (status) => {
    const c = await insertCategory(db, { status });
    const storage = new FakeStorage();
    const e = (await rejection(
      createProduct(admin, valid({ categoryId: c.id }), png(), deps(storage)),
    )) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
    expect(await db.select().from(products)).toHaveLength(0);
    expect(storage.files.size).toBe(0);
  });

  it("create: an active category works and the admin DTO carries id, name and status", async () => {
    const { product } = await createProduct(admin, valid(), null, deps());
    expect(product).toMatchObject({ categoryId: catId, category: "Kitchen", categoryStatus: "active" });
  });

  it("update: unknown categoryId -> fieldErrors.categoryId and nothing saved", async () => {
    const p = await insertProduct(db, { categoryId: catId, name: "Keep" });
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ categoryId: UNKNOWN, name: "Changed" }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
    expect(await catOf(p.id)).toBe(catId);
    expect((await stockOf(p.id)).name).toBe("Keep");
  });

  it("update: missing categoryId -> fieldErrors.categoryId", async () => {
    const p = await insertProduct(db, { categoryId: catId });
    const raw = { ...valid() } as Record<string, unknown>;
    delete raw.categoryId;
    const e = (await rejection(updateProduct(admin, p.id, raw, null, deps()))) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
  });

  it("update: keeping the already-inactive current category is allowed", async () => {
    const inactive = await insertCategory(db, { name: "Dormant", slug: "dormant", status: "inactive" });
    const p = await insertProduct(db, { categoryId: inactive.id, name: "Old" });
    const r = await updateProduct(admin, p.id, valid({ categoryId: inactive.id, name: "New" }), null, deps());
    expect(r.product).toMatchObject({ name: "New", categoryId: inactive.id, categoryStatus: "inactive" });
  });

  it("update: switching TO an inactive category is rejected", async () => {
    const inactive = await insertCategory(db, { name: "Dormant", slug: "dormant", status: "inactive" });
    const p = await insertProduct(db, { categoryId: catId });
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ categoryId: inactive.id }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
    expect(await catOf(p.id)).toBe(catId);
  });

  it("update: switching from an inactive category to an active one is allowed", async () => {
    const inactive = await insertCategory(db, { name: "Dormant", slug: "dormant", status: "inactive" });
    const p = await insertProduct(db, { categoryId: inactive.id });
    const r = await updateProduct(admin, p.id, valid({ categoryId: catId }), null, deps());
    expect(r.product.categoryId).toBe(catId);
  });

  it("listAdminCategories returns every status and requires an admin", async () => {
    await insertCategory(db, { name: "Zed", slug: "zed", status: "archived" });
    const list = await listAdminCategories(admin, deps());
    expect(list.map((c) => [c.name, c.status])).toEqual([
      ["Kitchen", "active"],
      ["Zed", "archived"],
    ]);
    expect(await rejection(listAdminCategories(actorWith({ role: "customer" }), deps()))).toBeInstanceOf(ForbiddenError);
  });

  it("admin list filter by category id returns only that category's products", async () => {
    const other = await insertCategory(db, { name: "Other", slug: "other" });
    await insertProduct(db, { slug: "in-kitchen", categoryId: catId });
    await insertProduct(db, { slug: "in-other", categoryId: other.id });
    const r = await listAdminProducts(
      admin,
      { page: 1, pageSize: 10, sort: "updated", category: other.id } as AdminProductQuery,
      deps(),
    );
    expect(r.items.map((p) => p.slug)).toEqual(["in-other"]);
  });
});

describe("products in an archived category (CAT-06)", () => {
  /** Archive the product first, then the category (the only legal order). */
  async function archivedPair() {
    const cat = await insertCategory(db, { name: "Gone", slug: "gone" });
    const p = await insertProduct(db, { categoryId: cat.id, name: "Orphan" });
    await setProductStatus(admin, p.id, "archived", deps());
    await db.update(categories).set({ status: "archived" }).where(eq(categories.id, cat.id));
    return { cat, p };
  }
  const MSG = 'Its category "Gone" is archived. Reactivate the category or move the product first.';

  it.each(["active", "inactive"])("setProductStatus %s is rejected and nothing changes", async (status) => {
    const { p } = await archivedPair();
    const e = (await rejection(setProductStatus(admin, p.id, status, deps()))) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.message).toBe(MSG);
    expect(e.fieldErrors.status).toBe(MSG);
    expect((await stockOf(p.id)).status).toBe("archived");
  });

  it("archiving the product is allowed (re-archive)", async () => {
    const { p } = await archivedPair();
    const r = await setProductStatus(admin, p.id, "archived", deps());
    expect(r.product.status).toBe("archived");
  });

  it("archiving an active product is allowed even if its category is archived underneath", async () => {
    const cat = await insertCategory(db, { name: "Gone", slug: "gone" });
    const p = await insertProduct(db, { categoryId: cat.id });
    await db.update(categories).set({ status: "archived" }).where(eq(categories.id, cat.id));
    const r = await setProductStatus(admin, p.id, "archived", deps());
    expect(r.product.status).toBe("archived");
  });

  it("in an inactive category, set active is allowed", async () => {
    const cat = await insertCategory(db, { name: "Dormant", slug: "dormant", status: "inactive" });
    const p = await insertProduct(db, { categoryId: cat.id, status: "inactive" });
    const r = await setProductStatus(admin, p.id, "active", deps());
    expect(r.product).toMatchObject({ status: "active", categoryStatus: "inactive" });
  });

  it.each(["active", "inactive"])("updateProduct keeping the archived category with status %s is rejected", async (status) => {
    const { cat, p } = await archivedPair();
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ categoryId: cat.id, status, name: "Changed" }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.status).toBe(
      "This product's category is archived. Archive the product, or move it to an active category.",
    );
    expect(await stockOf(p.id)).toMatchObject({ name: "Orphan", status: "archived" });
  });

  it("updateProduct keeping the archived category with status archived succeeds", async () => {
    const { cat, p } = await archivedPair();
    const r = await updateProduct(
      admin,
      p.id,
      valid({ categoryId: cat.id, status: "archived", name: "Renamed" }),
      null,
      deps(),
    );
    expect(r.product).toMatchObject({ name: "Renamed", status: "archived", categoryStatus: "archived" });
  });

  it("updateProduct moving to a different archived category -> fieldErrors.categoryId", async () => {
    const { p } = await archivedPair();
    const other = await insertCategory(db, { name: "Other Gone", slug: "other-gone", status: "archived" });
    const e = (await rejection(
      updateProduct(admin, p.id, valid({ categoryId: other.id, status: "archived" }), null, deps()),
    )) as ValidationError;
    expect(e.fieldErrors.categoryId).toBeTruthy();
  });

  it("updateProduct moving to an active category reactivates fine", async () => {
    const { p } = await archivedPair();
    const r = await updateProduct(admin, p.id, valid({ categoryId: catId, status: "active" }), null, deps());
    expect(r.product).toMatchObject({ status: "active", categoryId: catId });
  });
});
