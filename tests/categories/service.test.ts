// Admin category service (CAT-01..08, AUTH-05, D9).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories, products } from "@/lib/db/schema";
import {
  createCategory,
  getAdminCategory,
  listAdminCategoriesWithCounts,
  setCategoryStatus,
  updateCategory,
} from "@/features/categories/service";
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
beforeEach(async () => {
  await truncateAll(db);
  await insertFixtureAdmin(db);
});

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
const deps = () => ({ db: asDb(db) });
const MISSING = "33333333-3333-4333-8333-333333333333";

const valid = (over: Record<string, string> = {}) => ({
  name: "Snacks",
  slug: "",
  description: "Tasty things",
  status: "active",
  ...over,
});
const rowOf = async (id: string) =>
  (await db.select().from(categories).where(eq(categories.id, id)))[0];

describe("authorization on every entry point (AUTH-05, CAT-07)", () => {
  const bad: [string, unknown][] = [
    ["anonymous (no actor)", null],
    ["customer", actorWith({ role: "customer" })],
    ["inactive admin", actorWith({ status: "inactive" })],
    ["anonymous guest user", actorWith({ isAnonymous: true })],
    ["system", { id: null, role: "system" }],
  ];

  it.each(bad)("%s is rejected and nothing is written", async (_n, actor) => {
    const c = await insertCategory(db, { name: "Keep", slug: "keep" });
    const expected = actor === null ? UnauthorizedError : ForbiddenError;
    const a = actor as never;
    const d = deps();
    expect(await rejection(createCategory(a, valid(), d))).toBeInstanceOf(expected);
    expect(await rejection(updateCategory(a, c.id, valid({ name: "Hacked" }), d))).toBeInstanceOf(expected);
    expect(await rejection(setCategoryStatus(a, c.id, "archived", d))).toBeInstanceOf(expected);
    expect(await rejection(getAdminCategory(a, c.id, d))).toBeInstanceOf(expected);
    expect(await rejection(listAdminCategoriesWithCounts(a, d))).toBeInstanceOf(expected);
    expect(await rowOf(c.id)).toMatchObject({ name: "Keep", status: "active" });
    expect(await db.select().from(categories)).toHaveLength(1);
  });
});

describe("createCategory (CAT-01, CAT-02, CAT-03, CAT-04)", () => {
  it("creates a category with a generated slug and trims the name", async () => {
    const { category } = await createCategory(admin, valid({ name: "  Dried Fruit  " }), deps());
    expect(category).toMatchObject({
      name: "Dried Fruit",
      slug: "dried-fruit",
      description: "Tasty things",
      status: "active",
      productCount: 0,
    });
    expect((await rowOf(category.id)).name).toBe("Dried Fruit");
  });

  it("stores a blank description as null", async () => {
    const { category } = await createCategory(admin, valid({ description: "  " }), deps());
    expect(category.description).toBeNull();
  });

  it.each(["active", "inactive", "archived"])("accepts status %s", async (status) => {
    const { category } = await createCategory(admin, valid({ status }), deps());
    expect(category.status).toBe(status);
  });

  const fieldCases: [string, Record<string, string>, string][] = [
    ["missing name", { name: "" }, "name"],
    ["whitespace name", { name: "   " }, "name"],
    ["name > 100", { name: "x".repeat(101) }, "name"],
    ["invalid status", { status: "deleted" }, "status"],
    ["missing status", { status: "" }, "status"],
    ["slug with spaces", { slug: "has space" }, "slug"],
    ["slug with double hyphen", { slug: "a--b" }, "slug"],
    ["slug > 120", { slug: "s".repeat(121) }, "slug"],
    ["description > 2000", { description: "d".repeat(2001) }, "description"],
  ];
  it.each(fieldCases)("%s -> fieldErrors.%s and nothing saved", async (_n, over, field) => {
    const e = (await rejection(createCategory(admin, valid(over), deps()))) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(Object.keys(e.fieldErrors)).toContain(field);
    expect(await db.select().from(categories)).toHaveLength(0);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "name=x"],
  ])("garbage input (%s) is a validation error", async (_n, raw) => {
    expect(await rejection(createCategory(admin, raw, deps()))).toBeInstanceOf(ValidationError);
    expect(await db.select().from(categories)).toHaveLength(0);
  });

  it("CAT-02: a duplicate name differing only in case -> fieldErrors.name", async () => {
    await createCategory(admin, valid({ name: "Snacks" }), deps());
    const e = (await rejection(
      createCategory(admin, valid({ name: "  sNACKS ", slug: "other" }), deps()),
    )) as ValidationError;
    expect(e.fieldErrors.name).toBeTruthy();
    expect(await db.select().from(categories)).toHaveLength(1);
  });

  it("CAT-03: auto slug appends -2, -3 on collisions", async () => {
    await insertCategory(db, { name: "Other", slug: "toys" });
    const a = await createCategory(admin, valid({ name: "Toys!" }), deps());
    const b = await createCategory(admin, valid({ name: "TOYS?" }), deps());
    expect([a.category.slug, b.category.slug]).toEqual(["toys-2", "toys-3"]);
  });

  it("CAT-03: an explicit duplicate slug -> fieldErrors.slug, no suffix", async () => {
    await createCategory(admin, valid({ name: "A", slug: "taken" }), deps());
    const e = (await rejection(
      createCategory(admin, valid({ name: "B", slug: "taken" }), deps()),
    )) as ValidationError;
    expect(e.fieldErrors.slug).toBeTruthy();
    expect(await db.select().from(categories)).toHaveLength(1);
  });

  it("CAT-03: an explicit slug is lower-cased and used verbatim", async () => {
    const { category } = await createCategory(admin, valid({ slug: "My-Slug" }), deps());
    expect(category.slug).toBe("my-slug");
  });

  it("CAT-03: falls back to 'category' when the name has no usable characters", async () => {
    const { category } = await createCategory(admin, valid({ name: "!!!" }), deps());
    expect(category.slug).toBe("category");
  });
});

describe("updateCategory (CAT-01, CAT-02, CAT-03)", () => {
  it("updates fields and returns the previous slug", async () => {
    const c = await insertCategory(db, { name: "Old", slug: "old" });
    const r = await updateCategory(
      admin,
      c.id,
      valid({ name: "New", slug: "new", description: "d2", status: "inactive" }),
      deps(),
    );
    expect(r.previousSlug).toBe("old");
    expect(r.category).toMatchObject({ name: "New", slug: "new", description: "d2", status: "inactive" });
    expect(await rowOf(c.id)).toMatchObject({ name: "New", slug: "new", status: "inactive" });
  });

  it("a blank slug keeps the existing slug", async () => {
    const c = await insertCategory(db, { name: "Old", slug: "keep-me" });
    const r = await updateCategory(admin, c.id, valid({ name: "Renamed", slug: "" }), deps());
    expect(r.category.slug).toBe("keep-me");
    expect(r.previousSlug).toBe("keep-me");
  });

  it("keeping its own name (even with different case) and slug is fine", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    const r = await updateCategory(admin, c.id, valid({ name: "SNACKS", slug: "snacks" }), deps());
    expect(r.category.name).toBe("SNACKS");
  });

  it("another category's name (case-insensitive) -> fieldErrors.name", async () => {
    await insertCategory(db, { name: "Toys", slug: "toys" });
    const c = await insertCategory(db, { name: "Mine", slug: "mine" });
    const e = (await rejection(updateCategory(admin, c.id, valid({ name: "TOYS" }), deps()))) as ValidationError;
    expect(e.fieldErrors.name).toBeTruthy();
    expect((await rowOf(c.id)).name).toBe("Mine");
  });

  it("another category's slug -> fieldErrors.slug", async () => {
    await insertCategory(db, { name: "Toys", slug: "toys" });
    const c = await insertCategory(db, { name: "Mine", slug: "mine" });
    const e = (await rejection(
      updateCategory(admin, c.id, valid({ name: "Mine", slug: "toys" }), deps()),
    )) as ValidationError;
    expect(e.fieldErrors.slug).toBeTruthy();
    expect((await rowOf(c.id)).slug).toBe("mine");
  });

  it("invalid input saves nothing", async () => {
    const c = await insertCategory(db, { name: "Keep", slug: "keep" });
    const e = (await rejection(
      updateCategory(admin, c.id, valid({ name: "", status: "bogus" }), deps()),
    )) as ValidationError;
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["name", "status"]);
    expect(await rowOf(c.id)).toMatchObject({ name: "Keep", status: "active" });
  });

  it("an unknown id is NotFound", async () => {
    expect(await rejection(updateCategory(admin, MISSING, valid(), deps()))).toBeInstanceOf(NotFoundError);
  });
});

describe("setCategoryStatus (CAT-04, CAT-05)", () => {
  it("activate / deactivate / archive and back", async () => {
    const c = await insertCategory(db);
    for (const s of ["inactive", "archived", "active"] as const) {
      const r = await setCategoryStatus(admin, c.id, s, deps());
      expect(r.category.status).toBe(s);
      expect((await rowOf(c.id)).status).toBe(s);
    }
  });

  it("an invalid status -> fieldErrors.status and nothing changes", async () => {
    const c = await insertCategory(db);
    const e = (await rejection(setCategoryStatus(admin, c.id, "deleted", deps()))) as ValidationError;
    expect(e.fieldErrors.status).toBeTruthy();
    expect((await rowOf(c.id)).status).toBe("active");
  });

  it("an unknown id is NotFound", async () => {
    expect(await rejection(setCategoryStatus(admin, MISSING, "archived", deps()))).toBeInstanceOf(NotFoundError);
  });

  it("CAT-05: the service exposes no delete function", async () => {
    const mod = await import("@/features/categories/service");
    expect(Object.keys(mod).filter((k) => /delete|remove|destroy/i.test(k))).toEqual([]);
  });
});

describe("archiving is blocked while products use the category (CAT-06)", () => {
  it("setCategoryStatus: blocked by an active product, nothing changes", async () => {
    const c = await insertCategory(db, { name: "Used" });
    await insertProduct(db, { categoryId: c.id, status: "active" });
    const e = (await rejection(setCategoryStatus(admin, c.id, "archived", deps()))) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors.status).toMatch(/1 product still uses/);
    expect((await rowOf(c.id)).status).toBe("active");
  });

  it("an inactive product also blocks (only archived products are exempt)", async () => {
    const c = await insertCategory(db);
    await insertProduct(db, { categoryId: c.id, status: "inactive" });
    await insertProduct(db, { categoryId: c.id, status: "archived" });
    const e = (await rejection(setCategoryStatus(admin, c.id, "archived", deps()))) as ValidationError;
    expect(e.fieldErrors.status).toBeTruthy();
    expect((await rowOf(c.id)).status).toBe("active");
  });

  it("updateCategory: blocked when the edit moves the status to archived, other edits not saved", async () => {
    const c = await insertCategory(db, { name: "Used", slug: "used" });
    await insertProduct(db, { categoryId: c.id });
    await insertProduct(db, { categoryId: c.id });
    const e = (await rejection(
      updateCategory(admin, c.id, valid({ name: "Renamed", slug: "renamed", status: "archived" }), deps()),
    )) as ValidationError;
    expect(e.fieldErrors.status).toMatch(/2 products still use/);
    expect(await rowOf(c.id)).toMatchObject({ name: "Used", slug: "used", status: "active" });
  });

  it("deactivating is allowed while products use it", async () => {
    const c = await insertCategory(db);
    await insertProduct(db, { categoryId: c.id });
    const r = await setCategoryStatus(admin, c.id, "inactive", deps());
    expect(r.category.status).toBe("inactive");
  });

  it("allowed once the products are archived", async () => {
    const c = await insertCategory(db);
    const p = await insertProduct(db, { categoryId: c.id });
    await db.update(products).set({ status: "archived" }).where(eq(products.id, p.id));
    const r = await setCategoryStatus(admin, c.id, "archived", deps());
    expect(r.category.status).toBe("archived");
  });

  it("allowed once the products are reassigned to another category", async () => {
    const c = await insertCategory(db);
    const other = await insertCategory(db);
    const p = await insertProduct(db, { categoryId: c.id });
    await db.update(products).set({ categoryId: other.id }).where(eq(products.id, p.id));
    const r = await updateCategory(admin, c.id, valid({ name: c.name, slug: c.slug, status: "archived" }), deps());
    expect(r.category.status).toBe("archived");
  });

  it("an already archived category can be re-saved as archived", async () => {
    const c = await insertCategory(db, { status: "archived" });
    await insertProduct(db, { categoryId: c.id, status: "archived" });
    const r = await setCategoryStatus(admin, c.id, "archived", deps());
    expect(r.category.status).toBe("archived");
  });
});

describe("admin reads (CAT-08)", () => {
  it("lists every status with counts of non-archived products", async () => {
    const a = await insertCategory(db, { name: "Alpha", slug: "alpha" });
    const b = await insertCategory(db, { name: "beta", slug: "beta", status: "archived" });
    await insertProduct(db, { categoryId: a.id, status: "active" });
    await insertProduct(db, { categoryId: a.id, status: "inactive" });
    await insertProduct(db, { categoryId: a.id, status: "archived" });
    const list = await listAdminCategoriesWithCounts(admin, deps());
    expect(list.map((c) => [c.name, c.productCount, c.status])).toEqual([
      ["Alpha", 2, "active"],
      ["beta", 0, "archived"],
    ]);
    expect(list[1].id).toBe(b.id);
  });

  it("getAdminCategory returns the category or null", async () => {
    const c = await insertCategory(db, { name: "Z", slug: "z" });
    expect(await getAdminCategory(admin, c.id, deps())).toMatchObject({ id: c.id, name: "Z" });
    expect(await getAdminCategory(admin, MISSING, deps())).toBeNull();
  });
});
