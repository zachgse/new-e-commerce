// Optional `expected` stale-state guard on the category service (D14, AI-11).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories } from "@/lib/db/schema";
import { setCategoryStatus, updateCategory } from "@/features/categories/service";
import { ConflictError } from "@/lib/errors";
import { insertCategory, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";
import { mkAdmin } from "../helpers/assistant";
import type { AppUser } from "@/lib/auth/session";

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

const row = async (id: string) => (await db.select().from(categories).where(eq(categories.id, id)))[0];
const input = (over: Record<string, string> = {}) => ({ name: "Snacks", slug: "", description: "d", status: "active", ...over });

describe("updateCategory expected", () => {
  it("absent: old behaviour", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await updateCategory(admin, c.id, input({ name: "Snack Foods" }), { db: asDb(db) });
    expect((await row(c.id)).name).toBe("Snack Foods");
  });

  it("matching expected applies", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await updateCategory(admin, c.id, input({ name: "Snack Foods" }), {
      db: asDb(db),
      expected: { name: "Snacks", status: "active" },
    });
    expect((await row(c.id)).name).toBe("Snack Foods");
  });

  it("mismatched name: ConflictError and nothing written", async () => {
    const c = await insertCategory(db, { name: "Munchies", slug: "snacks" });
    const err = await rejection(updateCategory(admin, c.id, input({ description: "new" }), { db: asDb(db), expected: { name: "Snacks" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(await row(c.id)).toMatchObject({ name: "Munchies", description: null });
  });

  it("mismatched status: ConflictError and nothing written", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks", status: "inactive" });
    const err = await rejection(
      updateCategory(admin, c.id, input({ name: "Snack Foods", status: "inactive" }), { db: asDb(db), expected: { status: "active" } }),
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(c.id)).name).toBe("Snacks");
  });
});

describe("setCategoryStatus expected", () => {
  it("absent: old behaviour", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await setCategoryStatus(admin, c.id, "inactive", { db: asDb(db) });
    expect((await row(c.id)).status).toBe("inactive");
  });

  it("matching expected applies", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await setCategoryStatus(admin, c.id, "inactive", { db: asDb(db), expected: { name: "Snacks", status: "active" } });
    expect((await row(c.id)).status).toBe("inactive");
  });

  it("mismatched status: ConflictError, status unchanged", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks", status: "archived" });
    const err = await rejection(setCategoryStatus(admin, c.id, "inactive", { db: asDb(db), expected: { status: "active" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(c.id)).status).toBe("archived");
  });

  it("mismatched name: ConflictError, status unchanged", async () => {
    const c = await insertCategory(db, { name: "Beverages", slug: "snacks" });
    const err = await rejection(setCategoryStatus(admin, c.id, "inactive", { db: asDb(db), expected: { name: "Snacks" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(c.id)).status).toBe("active");
  });

  it("the archive path (its own locked transaction) honours expected too", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks", status: "inactive" });
    const err = await rejection(setCategoryStatus(admin, c.id, "archived", { db: asDb(db), expected: { status: "active" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(c.id)).status).toBe("inactive");
  });
});

describe("expected slug / description (AI-11)", () => {
  it("mismatched slug: ConflictError and nothing written (update and status paths)", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "new-slug" });
    const a = await rejection(updateCategory(admin, c.id, input({ description: "z", slug: "new-slug" }), { db: asDb(db), expected: { slug: "old-slug" } }));
    const b = await rejection(setCategoryStatus(admin, c.id, "inactive", { db: asDb(db), expected: { slug: "old-slug" } }));
    expect(a).toBeInstanceOf(ConflictError);
    expect(b).toBeInstanceOf(ConflictError);
    expect(await row(c.id)).toMatchObject({ description: null, status: "active" });
  });

  it("mismatched description: ConflictError and nothing written", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks", description: "changed" });
    const err = await rejection(updateCategory(admin, c.id, input({ name: "Snack Foods", description: "changed" }), { db: asDb(db), expected: { description: "orig" } }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await row(c.id)).name).toBe("Snacks");
  });

  it("a null description compares as the empty string", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks", description: null });
    await setCategoryStatus(admin, c.id, "inactive", { db: asDb(db), expected: { description: "", slug: "snacks" } });
    expect((await row(c.id)).status).toBe("inactive");
    const err = await rejection(setCategoryStatus(admin, c.id, "active", { db: asDb(db), expected: { description: "x" } }));
    expect(err).toBeInstanceOf(ConflictError);
  });
});
