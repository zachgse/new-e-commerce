// Live product search service: same matching/visibility as the catalog list (PROD-09, D12).
import { describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
// The repository's default db is routed to the PGlite instance created below.
vi.mock("@/lib/db/client", () => ({
  db: new Proxy({}, { get: (_t, prop) => (h.db as Record<string | symbol, unknown>)[prop] }),
}));

// Relative path on purpose: with the "@/" alias, vi.mock("next/cache") does not apply
// to this module on Windows (alias root uses backslashes).
import { listProducts, searchProducts } from "../../features/products/services/catalog-service";
import { parseCatalogQuery } from "@/features/products/schemas/catalog-query";
import { insertProduct, truncateAll, type TestDb } from "../helpers/db";

// One in-memory PGlite per file, created lazily. No hooks: each test resets
// state itself via fresh(), so test order does not matter.
let ctx: ReturnType<typeof createTestDb> | undefined;
async function fresh(): Promise<TestDb> {
  ctx ??= createTestDb();
  const { db } = await ctx;
  h.db = db;
  await truncateAll(db);
  return db;
}

async function seed(db: TestDb) {
  const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
  await insertProduct(db, { slug: "shoe-ok", name: "Red Shoe", amount: "100.00", stock: 3, image: "/s.png", createdAt: t(1) });
  await insertProduct(db, { slug: "shoe-oos", name: "Red Shoe OOS", stock: 0, createdAt: t(2) });
  await insertProduct(db, { slug: "shoe-inactive", name: "Red Shoe Inactive", status: "inactive", createdAt: t(3) });
  await insertProduct(db, { slug: "shoe-archived", name: "Red Shoe Archived", status: "archived", createdAt: t(4) });
  await insertProduct(db, { slug: "bag-ok", name: "Blue Bag", amount: "50.00", stock: 1, createdAt: t(5) });
}

describe("searchProducts", () => {
  it("matches by name, case-insensitively, and maps to catalog DTOs", async () => {
    await seed(await fresh());
    const r = await searchProducts("rEd sho");
    expect(r.map((p) => p.slug)).toEqual(["shoe-ok"]);
    expect(r[0]).toMatchObject({ name: "Red Shoe", priceCents: 10000, stock: 3, inStock: true, image: "/s.png" });
  });

  it("returns the same matches as listProducts for the same q", async () => {
    const db = await fresh();
    await seed(db);
    await insertProduct(db, { slug: "shoe-2", name: "Green Shoe" });
    const listed = await listProducts(parseCatalogQuery({ q: "shoe" }));
    const searched = await searchProducts("shoe");
    expect(searched.map((p) => p.slug)).toEqual(listed.items.map((p) => p.slug));
    expect(searched.map((p) => p.slug).sort()).toEqual(["shoe-2", "shoe-ok"]);
  });

  it("excludes inactive, archived and out-of-stock products", async () => {
    await seed(await fresh());
    expect((await searchProducts("shoe")).map((p) => p.slug)).toEqual(["shoe-ok"]);
  });

  it("respects the limit argument", async () => {
    const db = await fresh();
    for (let i = 0; i < 5; i++) await insertProduct(db, { slug: `m-${i}`, name: `Mug ${i}` });
    expect(await searchProducts("mug", 3)).toHaveLength(3);
    expect(await searchProducts("mug")).toHaveLength(5);
  });

  it("defaults the limit to 6", async () => {
    const db = await fresh();
    for (let i = 0; i < 8; i++) await insertProduct(db, { slug: `c-${i}`, name: `Cup ${i}` });
    expect(await searchProducts("cup")).toHaveLength(6);
  });

  it("returns an empty list for no matches and for blank q", async () => {
    await seed(await fresh());
    expect(await searchProducts("zzzz")).toEqual([]);
    expect(await searchProducts("   ")).toEqual([]);
  });

  it("treats LIKE wildcards literally", async () => {
    await seed(await fresh());
    expect(await searchProducts("%")).toEqual([]);
    expect(await searchProducts("_ed")).toEqual([]);
  });
});
