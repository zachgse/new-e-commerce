// Admin user management (AUTH-04, AUTH-05, USER-04..07).
// PGlite is single-connection: the admin-vs-admin race test runs the two
// transactions serialized, so it proves the "actor re-verified under lock"
// logic, not Postgres row-lock interleaving.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { AppUser } from "@/lib/auth/session";
import { accounts, sessions, users } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import {
  changeUserRole,
  changeUserStatus,
  getAdminUserDetail,
  listAdminUsers,
} from "@/features/users/service";
import { parseAdminUserQuery, type AdminUserQuery } from "@/features/users/query";
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/lib/errors";
import { insertOrder, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, rejection } from "../helpers/orders";

// The services default to the real pool; every call below passes deps.db.
vi.mock("@/lib/db/client", () => ({ db: undefined }));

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

type Row = Awaited<ReturnType<typeof insertUser>>;
const asApp = (u: Row): AppUser => u as unknown as AppUser;
const deps = () => ({ db: asDb(db) });
const query = (over: Partial<AdminUserQuery> = {}): AdminUserQuery => ({
  includeGuests: false,
  page: 1,
  pageSize: 20,
  ...over,
});

const admin = (over: Partial<typeof users.$inferInsert> = {}) => insertUser(db, { role: "admin", ...over });

async function roleOf(id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  return { role: u.role, status: u.status };
}
async function addSession(userId: string) {
  await db.insert(sessions).values({
    userId,
    token: `tok-${Math.random().toString(36).slice(2)}`,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
}
const sessionCount = async (userId: string) =>
  (await db.select().from(sessions).where(eq(sessions.userId, userId))).length;

describe("admin user access control (AUTH-04, AUTH-05)", () => {
  it("rejects an anonymous (null) actor with Unauthorized on every entry point", async () => {
    const target = await insertUser(db);
    const nobody = null as unknown as AppUser;
    expect(await rejection(listAdminUsers(nobody, query(), deps()))).toBeInstanceOf(UnauthorizedError);
    expect(await rejection(getAdminUserDetail(nobody, target.id, deps()))).toBeInstanceOf(UnauthorizedError);
    expect(await rejection(changeUserRole(nobody, target.id, "admin", deps()))).toBeInstanceOf(UnauthorizedError);
    expect(await rejection(changeUserStatus(nobody, target.id, "inactive", deps()))).toBeInstanceOf(UnauthorizedError);
  });

  it("rejects a customer actor with Forbidden and changes nothing (cannot self-promote)", async () => {
    const c = await insertUser(db);
    const target = await insertUser(db);
    expect(await rejection(listAdminUsers(asApp(c), query(), deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getAdminUserDetail(asApp(c), target.id, deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(changeUserRole(asApp(c), target.id, "admin", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(changeUserRole(asApp(c), c.id, "admin", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(changeUserStatus(asApp(c), target.id, "inactive", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await roleOf(c.id)).toEqual({ role: "customer", status: "active" });
    expect(await roleOf(target.id)).toEqual({ role: "customer", status: "active" });
  });

  it("rejects an inactive admin and an anonymous-guest admin", async () => {
    const inactive = await admin({ status: "inactive" });
    const guestAdmin = await admin({ isAnonymous: true });
    const target = await insertUser(db);
    for (const a of [inactive, guestAdmin]) {
      expect(await rejection(listAdminUsers(asApp(a), query(), deps()))).toBeInstanceOf(ForbiddenError);
      expect(await rejection(changeUserStatus(asApp(a), target.id, "inactive", deps()))).toBeInstanceOf(ForbiddenError);
    }
    expect(await roleOf(target.id)).toEqual({ role: "customer", status: "active" });
  });

  it("a stale 'admin' actor object whose DB row was demoted is rejected under lock", async () => {
    const a = await admin();
    const b = await admin();
    const victim = await insertUser(db);
    // b demotes a; a's in-memory actor still says admin
    await changeUserRole(asApp(b), a.id, "customer", deps());
    expect(await rejection(changeUserStatus(asApp(a), victim.id, "inactive", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await roleOf(victim.id)).toEqual({ role: "customer", status: "active" });
  });

  it("two admins demoting each other: exactly one succeeds, an active admin always remains", async () => {
    const a = await admin();
    const b = await admin();
    const settled = await Promise.allSettled([
      changeUserRole(asApp(a), b.id, "customer", deps()),
      changeUserRole(asApp(b), a.id, "customer", deps()),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ForbiddenError);
    const admins = (await db.select().from(users)).filter((u) => u.role === "admin" && u.status === "active");
    expect(admins).toHaveLength(1);
  });
});

describe("listAdminUsers (USER-01, USER-02, architecture §8)", () => {
  it("excludes anonymous guests by default; includes them with includeGuests", async () => {
    const a = await admin();
    const c = await insertUser(db);
    const g = await insertUser(db, { isAnonymous: true });
    const def = await listAdminUsers(asApp(a), query(), deps());
    expect(def.items.map((u) => u.id).sort()).toEqual([a.id, c.id].sort());
    expect(def.total).toBe(2);
    const all = await listAdminUsers(asApp(a), query({ includeGuests: true }), deps());
    expect(all.items.map((u) => u.id)).toContain(g.id);
    expect(all.total).toBe(3);
  });

  it("filters by role, status, and search; paginates", async () => {
    const a = await admin();
    await insertUser(db, { email: "alice@example.com", name: "Alice" });
    await insertUser(db, { email: "bob@example.com", name: "Bob", status: "inactive" });
    const cs = await listAdminUsers(asApp(a), query({ role: "customer" }), deps());
    expect(cs.total).toBe(2);
    const inact = await listAdminUsers(asApp(a), query({ status: "inactive" }), deps());
    expect(inact.items.map((u) => u.email)).toEqual(["bob@example.com"]);
    const search = await listAdminUsers(asApp(a), query({ q: "ALI" }), deps());
    expect(search.items.map((u) => u.email)).toEqual(["alice@example.com"]);
    const wildcard = await listAdminUsers(asApp(a), query({ q: "%" }), deps());
    expect(wildcard.total).toBe(0); // LIKE wildcards are escaped
    const p1 = await listAdminUsers(asApp(a), query({ pageSize: 2 }), deps());
    expect(p1).toMatchObject({ total: 3, totalPages: 2, page: 1 });
    expect(p1.items).toHaveLength(2);
    const p2 = await listAdminUsers(asApp(a), query({ pageSize: 2, page: 2 }), deps());
    expect(p2.items).toHaveLength(1);
  });

  it("never returns password, token, or account/session fields", async () => {
    const a = await admin();
    const c = await insertUser(db, { email: "secret@example.com" });
    await db.insert(accounts).values({
      userId: c.id,
      accountId: c.id,
      providerId: "google",
      password: "HASH-SHOULD-NOT-LEAK",
      accessToken: "ACCESS-TOKEN-LEAK",
      refreshToken: "REFRESH-TOKEN-LEAK",
      idToken: "ID-TOKEN-LEAK",
    });
    await addSession(c.id);
    const list = await listAdminUsers(asApp(a), query({ includeGuests: true }), deps());
    const detail = await getAdminUserDetail(asApp(a), c.id, deps());
    const dump = JSON.stringify([list, detail]);
    expect(dump).not.toMatch(/HASH-SHOULD-NOT-LEAK|ACCESS-TOKEN-LEAK|REFRESH-TOKEN-LEAK|ID-TOKEN-LEAK|tok-/);
    const allowed = ["id", "name", "email", "phone", "role", "status", "isAnonymous", "createdAt"];
    for (const item of list.items) expect(Object.keys(item).sort()).toEqual([...allowed].sort());
    expect(Object.keys(detail!)).not.toEqual(expect.arrayContaining(["password", "token"]));
  });
});

describe("getAdminUserDetail (USER-03)", () => {
  it("returns order count and recent orders; null for unknown or malformed ids", async () => {
    const a = await admin();
    const c = await insertUser(db);
    await insertOrder(db, c.id);
    await insertOrder(db, c.id, { totalAmount: "20.00", subtotal: "20.00" });
    const d = await getAdminUserDetail(asApp(a), c.id, deps());
    expect(d?.orderCount).toBe(2);
    expect(d?.recentOrders).toHaveLength(2);
    expect(d?.recentOrders.map((o) => o.totalCents).sort()).toEqual([1000, 2000]);
    expect(await getAdminUserDetail(asApp(a), "44444444-4444-4444-8444-444444444444", deps())).toBeNull();
    expect(await getAdminUserDetail(asApp(a), "not-a-uuid", deps())).toBeNull();
  });
});

describe("changeUserRole / changeUserStatus rules (USER-04..07)", () => {
  it("promotes a customer to admin and demotes back", async () => {
    const a = await admin();
    const c = await insertUser(db);
    expect(await changeUserRole(asApp(a), c.id, "admin", deps())).toEqual({ changed: true });
    expect((await roleOf(c.id)).role).toBe("admin");
    expect(await changeUserRole(asApp(a), c.id, "customer", deps())).toEqual({ changed: true });
    expect((await roleOf(c.id)).role).toBe("customer");
  });

  it("blocks changing your own role or status (the sole admin cannot lock themselves out)", async () => {
    const a = await admin();
    expect(await rejection(changeUserRole(asApp(a), a.id, "customer", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(changeUserStatus(asApp(a), a.id, "inactive", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await roleOf(a.id)).toEqual({ role: "admin", status: "active" });
  });

  it("an admin cannot demote or deactivate themselves even when other admins exist", async () => {
    const a = await admin();
    await admin();
    expect(await rejection(changeUserRole(asApp(a), a.id, "customer", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await roleOf(a.id)).toEqual({ role: "admin", status: "active" });
  });

  it("cannot make an anonymous guest an administrator", async () => {
    const a = await admin();
    const g = await insertUser(db, { isAnonymous: true });
    const e = await rejection(changeUserRole(asApp(a), g.id, "admin", deps()));
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as ValidationError).fieldErrors).toHaveProperty("role");
    expect((await roleOf(g.id)).role).toBe("customer");
  });

  it("last active admin stays protected: with 2 admins, one demotes the other; the survivor cannot demote self", async () => {
    const a = await admin();
    const b = await admin();
    await changeUserStatus(asApp(a), b.id, "inactive", deps());
    // b is no longer an active admin; a is the last one and cannot be removed by anyone
    expect(await rejection(changeUserRole(asApp(b), a.id, "customer", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(changeUserRole(asApp(a), a.id, "customer", deps()))).toBeInstanceOf(ForbiddenError);
    expect(await roleOf(a.id)).toEqual({ role: "admin", status: "active" });
  });

  it("deactivating a user deletes all their sessions, leaves others' sessions", async () => {
    const a = await admin();
    const c = await insertUser(db);
    const other = await insertUser(db);
    await addSession(c.id);
    await addSession(c.id);
    await addSession(other.id);
    expect(await changeUserStatus(asApp(a), c.id, "inactive", deps())).toEqual({ changed: true });
    expect((await roleOf(c.id)).status).toBe("inactive");
    expect(await sessionCount(c.id)).toBe(0);
    expect(await sessionCount(other.id)).toBe(1);
  });

  it("deactivating an admin also removes their sessions and admin access", async () => {
    const a = await admin();
    const b = await admin();
    await addSession(b.id);
    await changeUserStatus(asApp(a), b.id, "inactive", deps());
    expect(await sessionCount(b.id)).toBe(0);
    expect(await rejection(listAdminUsers(asApp({ ...b, status: "inactive" } as Row), query(), deps()))).toBeInstanceOf(ForbiddenError);
  });

  it("changing role only does not delete sessions", async () => {
    const a = await admin();
    const c = await insertUser(db);
    await addSession(c.id);
    await changeUserRole(asApp(a), c.id, "admin", deps());
    expect(await sessionCount(c.id)).toBe(1);
  });

  it("reactivating restores status without recreating sessions", async () => {
    const a = await admin();
    const c = await insertUser(db, { status: "inactive" });
    expect(await changeUserStatus(asApp(a), c.id, "active", deps())).toEqual({ changed: true });
    expect((await roleOf(c.id)).status).toBe("active");
    expect(await sessionCount(c.id)).toBe(0);
  });

  it("same-value change is a no-op and keeps sessions", async () => {
    const a = await admin();
    const c = await insertUser(db);
    await addSession(c.id);
    expect(await changeUserStatus(asApp(a), c.id, "active", deps())).toEqual({ changed: false });
    expect(await changeUserRole(asApp(a), c.id, "customer", deps())).toEqual({ changed: false });
    expect(await sessionCount(c.id)).toBe(1);
  });

  it("rejects invalid role/status values", async () => {
    const a = await admin();
    const c = await insertUser(db);
    for (const bad of ["superadmin", "", null, undefined, 1, "ADMIN"]) {
      expect(await rejection(changeUserRole(asApp(a), c.id, bad, deps()))).toBeInstanceOf(ValidationError);
      expect(await rejection(changeUserStatus(asApp(a), c.id, bad, deps()))).toBeInstanceOf(ValidationError);
    }
    expect(await roleOf(c.id)).toEqual({ role: "customer", status: "active" });
  });

  it("malformed or unknown target ids are NotFound", async () => {
    const a = await admin();
    expect(await rejection(changeUserRole(asApp(a), "nope", "admin", deps()))).toBeInstanceOf(NotFoundError);
    expect(
      await rejection(changeUserStatus(asApp(a), "55555555-5555-4555-8555-555555555555", "inactive", deps())),
    ).toBeInstanceOf(NotFoundError);
  });
});

describe("parseAdminUserQuery (USER-02, URL params)", () => {
  it("hostile or malformed params fall back to safe defaults", () => {
    const q = parseAdminUserQuery({ role: "root", status: ["bogus"], page: "-3", q: "  ", guests: "yes" });
    expect(q).toMatchObject({ role: undefined, status: undefined, page: 1, q: undefined, includeGuests: false });
  });
  it("valid params are preserved", () => {
    const q = parseAdminUserQuery({ role: "admin", status: "inactive", page: "3", q: " bob ", guests: "1" });
    expect(q).toMatchObject({ role: "admin", status: "inactive", page: 3, q: "bob", includeGuests: true });
  });
});
