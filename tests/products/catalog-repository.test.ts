// Storefront visibility: only status = 'active' AND stock > 0 (D12, PROD-09 extended).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { products } from "@/lib/db/schema";
import {
  getActiveBySlug,
  listActive,
  listCategories,
  listRelated,
  listTrending,
} from "@/features/products/repositories/product-repository";
import { insertProduct, truncateAll, type TestDb } from "../helpers/db";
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
