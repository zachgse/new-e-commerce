// Storefront visibility: only status = 'active' AND stock > 0 (D12, PROD-09 extended).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories, products } from "@/lib/db/schema";
import {
  getActiveBySlug,
  listActive,
  listCategories,
  listRelated,
  listTrending,
  resolveCategoryId,
} from "@/features/products/repositories/product-repository";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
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

const D = () => asDb(db);
const base = { page: 1, pageSize: 50 };
const slugs = (rows: { slug: string }[]) => rows.map((r) => r.slug).sort();

/** shoes: 1 visible + 3 hidden; bags: 1 visible + 1 hidden; hats: all hidden. */
async function seed() {
  const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
  await insertProduct(db, { slug: "shoe-ok", name: "Red Shoe", category: "shoes", amount: "100.00", stock: 3, status: "active", image: "/shoe.png", createdAt: t(1) });
  await insertProduct(db, { slug: "shoe-oos", name: "Red Shoe OOS", category: "shoes", amount: "100.00", stock: 0, status: "active", createdAt: t(2) });
  await insertProduct(db, { slug: "shoe-inactive", name: "Red Shoe Inactive", category: "shoes", amount: "100.00", stock: 5, status: "inactive", createdAt: t(3) });
  await insertProduct(db, { slug: "shoe-archived", name: "Red Shoe Archived", category: "shoes", amount: "100.00", stock: 5, status: "archived", createdAt: t(4) });
  await insertProduct(db, { slug: "bag-ok", name: "Red Bag", category: "bags", amount: "50.00", stock: 1, status: "active", createdAt: t(5) });
  await insertProduct(db, { slug: "bag-oos", name: "Red Bag OOS", category: "bags", amount: "50.00", stock: 0, status: "active", createdAt: t(6) });
  await insertProduct(db, { slug: "hat-oos", name: "Hat", category: "hats", amount: "20.00", stock: 0, status: "active", createdAt: t(7) });
  await insertProduct(db, { slug: "hat-archived", name: "Hat 2", category: "hats", amount: "20.00", stock: 9, status: "archived", createdAt: t(8) });
}

describe("listActive visibility (PROD-09, D12)", () => {
  it("returns only active products with stock > 0 and counts only those", async () => {
    await seed();
    const r = await listActive(base, D());
    expect(slugs(r.items)).toEqual(["bag-ok", "shoe-ok"]);
    expect(r.total).toBe(2);
  });

  it("applies the rule together with the q filter", async () => {
    await seed();
    const r = await listActive({ ...base, q: "red" }, D());
    expect(slugs(r.items)).toEqual(["bag-ok", "shoe-ok"]);
    expect(r.total).toBe(2);
    const none = await listActive({ ...base, q: "OOS" }, D());
    expect(none.items).toEqual([]);
    expect(none.total).toBe(0);
  });

  it("applies the rule together with the category filter", async () => {
    await seed();
    const r = await listActive({ ...base, category: "shoes" }, D());
    expect(slugs(r.items)).toEqual(["shoe-ok"]);
    expect(r.total).toBe(1);
    const hats = await listActive({ ...base, category: "hats" }, D());
    expect(hats.items).toEqual([]);
    expect(hats.total).toBe(0);
  });

  it("applies the rule together with price filters", async () => {
    await seed();
    const r = await listActive({ ...base, minPriceCents: 6000 }, D());
    expect(slugs(r.items)).toEqual(["shoe-ok"]);
    expect(r.total).toBe(1);
    const r2 = await listActive({ ...base, maxPriceCents: 6000 }, D());
    expect(slugs(r2.items)).toEqual(["bag-ok"]);
    expect(r2.total).toBe(1);
  });

  it("total ignores pagination but still excludes hidden products", async () => {
    await seed();
    const r = await listActive({ page: 1, pageSize: 1 }, D());
    expect(r.items).toHaveLength(1);
    expect(r.total).toBe(2);
  });

  it("a product becomes visible when restocked and hidden when stock hits 0", async () => {
    await seed();
    await db.update(products).set({ stock: 2 }).where(eq(products.slug, "shoe-oos"));
    await db.update(products).set({ stock: 0 }).where(eq(products.slug, "bag-ok"));
    const r = await listActive(base, D());
    expect(slugs(r.items)).toEqual(["shoe-ok", "shoe-oos"]);
  });
});

describe("getActiveBySlug visibility", () => {
  it("returns the visible product", async () => {
    await seed();
    expect((await getActiveBySlug("shoe-ok", D()))?.slug).toBe("shoe-ok");
  });

  it.each(["shoe-oos", "shoe-inactive", "shoe-archived", "hat-oos", "missing"])(
    "returns null for %s",
    async (slug) => {
      await seed();
      expect(await getActiveBySlug(slug, D())).toBeNull();
    },
  );
});

describe("listCategories visibility", () => {
  it("counts only visible products and omits categories with none", async () => {
    await seed();
    const cats = await listCategories(D());
    expect(cats.map((c) => [c.name, c.count])).toEqual([
      ["bags", 1],
      ["shoes", 1],
    ]);
    expect(cats.find((c) => c.name === "hats")).toBeUndefined();
  });

  it("representative image comes from a visible product only", async () => {
    await seed();
    await db.update(products).set({ image: "/hidden.png" }).where(eq(products.slug, "shoe-archived"));
    const shoes = (await listCategories(D())).find((c) => c.name === "shoes");
    expect(shoes?.image).toBe("/shoe.png");
  });

  it("returns an empty list when nothing is visible", async () => {
    await insertProduct(db, { slug: "x", category: "c", stock: 0 });
    expect(await listCategories(D())).toEqual([]);
  });
});

describe("listRelated / listTrending visibility", () => {
  it("listRelated excludes hidden products and the product itself", async () => {
    await seed();
    await insertProduct(db, { slug: "shoe-ok2", name: "Blue Shoe", category: "shoes", stock: 4 });
    const self = (await getActiveBySlug("shoe-ok", D()))!;
    const rel = await listRelated(self, 10, D());
    expect(slugs(rel)).toEqual(["shoe-ok2"]);
  });

  it("listRelated returns nothing when the only siblings are hidden", async () => {
    await seed();
    const self = (await getActiveBySlug("shoe-ok", D()))!;
    expect(await listRelated(self, 10, D())).toEqual([]);
  });

  it("listTrending excludes hidden products", async () => {
    await seed();
    const t = await listTrending(10, D());
    expect(slugs(t)).toEqual(["bag-ok", "shoe-ok"]);
  });

  it("listTrending respects the limit, newest visible first", async () => {
    await seed();
    const t = await listTrending(1, D());
    expect(t.map((p) => p.slug)).toEqual(["bag-ok"]);
  });
});

describe("category status hides products (CAT-10, CAT-11, D9)", () => {
  /** Same product shape in three categories: active, inactive, archived. */
  async function seedByCategoryStatus() {
    const act = await insertCategory(db, { name: "Active Cat", slug: "active-cat" });
    const ina = await insertCategory(db, { name: "Inactive Cat", slug: "inactive-cat", status: "inactive" });
    const arc = await insertCategory(db, { name: "Archived Cat", slug: "archived-cat", status: "archived" });
    await insertProduct(db, { slug: "p-act", name: "Gadget A", categoryId: act.id, stock: 2, image: "/a.png" });
    await insertProduct(db, { slug: "p-act-2", name: "Gadget A2", categoryId: act.id, stock: 2 });
    await insertProduct(db, { slug: "p-ina", name: "Gadget I", categoryId: ina.id, stock: 2, image: "/i.png" });
    await insertProduct(db, { slug: "p-arc", name: "Gadget R", categoryId: arc.id, stock: 2 });
    return { act, ina, arc };
  }

  it("listActive hides products whose category is inactive or archived, and total matches", async () => {
    await seedByCategoryStatus();
    const r = await listActive(base, D());
    expect(slugs(r.items)).toEqual(["p-act", "p-act-2"]);
    expect(r.total).toBe(2);
  });

  it("search (q) does not return products in a non-active category", async () => {
    await seedByCategoryStatus();
    const r = await listActive({ ...base, q: "gadget" }, D());
    expect(slugs(r.items)).toEqual(["p-act", "p-act-2"]);
    expect(r.total).toBe(2);
  });

  it("filtering by an inactive or archived category slug returns nothing", async () => {
    await seedByCategoryStatus();
    for (const category of ["inactive-cat", "archived-cat"]) {
      const r = await listActive({ ...base, category }, D());
      expect(r.items).toEqual([]);
      expect(r.total).toBe(0);
    }
  });

  it("getActiveBySlug returns null for products in a non-active category", async () => {
    await seedByCategoryStatus();
    expect((await getActiveBySlug("p-act", D()))?.slug).toBe("p-act");
    expect(await getActiveBySlug("p-ina", D())).toBeNull();
    expect(await getActiveBySlug("p-arc", D())).toBeNull();
  });

  it("listTrending excludes products in a non-active category", async () => {
    await seedByCategoryStatus();
    expect(slugs(await listTrending(10, D()))).toEqual(["p-act", "p-act-2"]);
  });

  it("listRelated is scoped to the category and empties once the category is no longer active", async () => {
    const { act } = await seedByCategoryStatus();
    const self = (await getActiveBySlug("p-act", D()))!;
    expect(slugs(await listRelated(self, 10, D()))).toEqual(["p-act-2"]);
    await db.update(categories).set({ status: "inactive" }).where(eq(categories.id, act.id));
    expect(await listRelated({ id: self.id, categoryId: act.id }, 10, D())).toEqual([]);
  });

  it("listCategories returns only active categories with visible products, with correct counts", async () => {
    const { act } = await seedByCategoryStatus();
    await insertCategory(db, { name: "Empty Cat", slug: "empty-cat" });
    const cats = await listCategories(D());
    expect(cats).toHaveLength(1);
    expect(cats[0]).toMatchObject({ id: act.id, name: "Active Cat", slug: "active-cat", count: 2, image: "/a.png" });
  });

  it("deactivating a category hides its products and drops it from listCategories; reactivating restores both", async () => {
    const { act } = await seedByCategoryStatus();
    await db.update(categories).set({ status: "inactive" }).where(eq(categories.id, act.id));
    expect((await listActive(base, D())).total).toBe(0);
    expect(await listCategories(D())).toEqual([]);
    await db.update(categories).set({ status: "active" }).where(eq(categories.id, act.id));
    expect((await listActive(base, D())).total).toBe(2);
    expect(await listCategories(D())).toHaveLength(1);
  });

  it("an active category product still needs status active and stock > 0", async () => {
    const c = await insertCategory(db, { name: "Mixed", slug: "mixed" });
    await insertProduct(db, { slug: "m-ok", categoryId: c.id, stock: 1 });
    await insertProduct(db, { slug: "m-oos", categoryId: c.id, stock: 0 });
    await insertProduct(db, { slug: "m-inactive", categoryId: c.id, stock: 1, status: "inactive" });
    expect(slugs((await listActive(base, D())).items)).toEqual(["m-ok"]);
    expect((await listCategories(D()))[0].count).toBe(1);
  });
});

describe("?category= filter: slug first, then case-insensitive name (CAT-10)", () => {
  async function seedCats() {
    const shoes = await insertCategory(db, { name: "Running Shoes", slug: "shoes" });
    const bags = await insertCategory(db, { name: "Bags & Packs", slug: "bags" });
    await insertProduct(db, { slug: "s1", categoryId: shoes.id });
    await insertProduct(db, { slug: "b1", categoryId: bags.id });
    return { shoes, bags };
  }

  it("matches by slug", async () => {
    await seedCats();
    expect(slugs((await listActive({ ...base, category: "shoes" }, D())).items)).toEqual(["s1"]);
  });

  it("matches the slug case-insensitively", async () => {
    await seedCats();
    expect(slugs((await listActive({ ...base, category: "SHOES" }, D())).items)).toEqual(["s1"]);
  });

  it("falls back to a case-insensitive name match", async () => {
    await seedCats();
    expect(slugs((await listActive({ ...base, category: "running shoes" }, D())).items)).toEqual(["s1"]);
    expect(slugs((await listActive({ ...base, category: "BAGS & PACKS" }, D())).items)).toEqual(["b1"]);
  });

  it("a slug match wins over another category name", async () => {
    const a = await insertCategory(db, { name: "Alpha", slug: "beta" });
    const b = await insertCategory(db, { name: "beta", slug: "gamma" });
    await insertProduct(db, { slug: "pa", categoryId: a.id });
    await insertProduct(db, { slug: "pb", categoryId: b.id });
    expect(await resolveCategoryId("beta", D())).toBe(a.id);
    expect(slugs((await listActive({ ...base, category: "beta" }, D())).items)).toEqual(["pa"]);
  });

  it("an unknown value returns an empty result, not everything", async () => {
    await seedCats();
    const r = await listActive({ ...base, category: "does-not-exist" }, D());
    expect(r.items).toEqual([]);
    expect(r.total).toBe(0);
    expect(await resolveCategoryId("does-not-exist", D())).toBeNull();
  });

  it("combines with q and price filters", async () => {
    const c = await insertCategory(db, { name: "Mix", slug: "mix" });
    await insertProduct(db, { slug: "cheap-red", name: "Red Thing", categoryId: c.id, amount: "5.00" });
    await insertProduct(db, { slug: "dear-red", name: "Red Item", categoryId: c.id, amount: "50.00" });
    await insertProduct(db, { slug: "dear-blue", name: "Blue Item", categoryId: c.id, amount: "50.00" });
    const r = await listActive({ ...base, category: "mix", q: "red", minPriceCents: 1000 }, D());
    expect(slugs(r.items)).toEqual(["dear-red"]);
  });

  it("rows carry the category id, name and slug", async () => {
    const { shoes } = await seedCats();
    const r = await listActive({ ...base, category: "shoes" }, D());
    expect(r.items[0]).toMatchObject({ categoryId: shoes.id, categoryName: "Running Shoes", categorySlug: "shoes" });
  });
});
