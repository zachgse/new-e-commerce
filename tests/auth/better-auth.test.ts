// USER-07 / AUTH-*: the REAL Better Auth instance from lib/auth/server.ts, run against PGlite.
// Only the db handle, env, and next/headers cookies are replaced; no network is used.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orders, users } from "@/lib/db/schema";
import { insertOrder, insertUser, truncateAll, type TestDb } from "../helpers/db";

const h = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/env", () => ({
  getEnv: () => ({
    BETTER_AUTH_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
  }),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => undefined, get: () => undefined, getAll: () => [] }),
}));

import { getAuth } from "@/lib/auth/server";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  h.db = db;
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
});

const userRow = async (email: string) =>
  (await db.select().from(users).where(eq(users.email, email)))[0];

async function signUp(email: string, extra: Record<string, unknown> = {}) {
  return getAuth().api.signUpEmail({
    body: { email, password: "correct horse battery", name: "T User", ...extra } as never,
    asResponse: false,
  });
}

describe("self-registration can never create an admin (USER-07)", () => {
  it("plain sign-up is a customer, active, with lowercased email", async () => {
    await signUp("New@Example.com");
    expect(await userRow("new@example.com")).toMatchObject({ role: "customer", status: "active" });
  });

  it("role/status sent by the client are ignored", async () => {
    await signUp("evil@example.com", { role: "admin", status: "inactive" });
    expect(await userRow("evil@example.com")).toMatchObject({ role: "customer", status: "active" });
  });

  it("the stored password is hashed, not plaintext", async () => {
    await signUp("hash@example.com");
    const u = await userRow("hash@example.com");
    const { accounts } = await import("@/lib/db/schema");
    const [acc] = await db.select().from(accounts).where(eq(accounts.userId, u.id));
    expect(acc.password).toBeTruthy();
    expect(acc.password).not.toContain("correct horse battery");
  });

  it("rejects short passwords and duplicate emails", async () => {
    await expect(signUp("short@example.com", { password: "short" })).rejects.toThrow();
    expect(await userRow("short@example.com")).toBeUndefined();
    await signUp("dup@example.com");
    await expect(signUp("DUP@example.com")).rejects.toThrow();
  });
});

describe("update-user cannot change role/status (USER-07)", () => {
  it("role/status in an update-user body are refused and nothing changes; normal fields still update", async () => {
    const auth = getAuth();
    await signUp("up@example.com");
    const signedIn = await auth.api.signInEmail({
      body: { email: "up@example.com", password: "correct horse battery" },
      returnHeaders: true,
    });
    const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(cookie).toContain("session_token");
    const headers = new Headers({ cookie });
    await expect(
      auth.api.updateUser({ headers, body: { role: "admin" } as never }),
    ).rejects.toThrow(/not allowed/i);
    await expect(
      auth.api.updateUser({ headers, body: { status: "inactive", name: "Renamed" } as never }),
    ).rejects.toThrow(/not allowed/i);
    expect(await userRow("up@example.com")).toMatchObject({ name: "T User", role: "customer", status: "active" });
    await auth.api.updateUser({ headers, body: { name: "Renamed", firstName: "Ann" } as never });
    expect(await userRow("up@example.com")).toMatchObject({
      name: "Renamed",
      firstName: "Ann",
      role: "customer",
      status: "active",
    });
  });

  // DEFECT (defense in depth only): Better Auth merges the hook result over the original data
  // ({...data, ...result.data}), so deleting keys in update.before has no effect.
  it("the update hook itself strips role/status even if reached from server code", async () => {
    const u = await insertUser(db, { email: "hook@example.com" });
    const ctx = (await getAuth().$context) as unknown as {
      internalAdapter: { updateUser: (id: string, data: Record<string, unknown>) => Promise<unknown> };
    };
    await ctx.internalAdapter.updateUser(u.id, { role: "admin", status: "inactive", name: "Hooked" });
    expect(await userRow("hook@example.com")).toMatchObject({ role: "customer", status: "active", name: "Hooked" });
  });
});

describe("deactivated users cannot sign in (USER-05)", () => {
  it("inactive user is refused a session; reactivating restores access", async () => {
    await signUp("gone@example.com");
    await db.update(users).set({ status: "inactive" }).where(eq(users.email, "gone@example.com"));
    await expect(
      getAuth().api.signInEmail({ body: { email: "gone@example.com", password: "correct horse battery" } }),
    ).rejects.toThrow();
    await db.update(users).set({ status: "active" }).where(eq(users.email, "gone@example.com"));
    const ok = await getAuth().api.signInEmail({
      body: { email: "gone@example.com", password: "correct horse battery" },
    });
    expect(ok.user.email).toBe("gone@example.com");
  });

  it("wrong password is rejected", async () => {
    await signUp("pw@example.com");
    await expect(
      getAuth().api.signInEmail({ body: { email: "pw@example.com", password: "wrong password!" } }),
    ).rejects.toThrow();
  });
});

describe("guest (anonymous) users (D11)", () => {
  it("anonymous sign-in creates a customer flagged anonymous", async () => {
    const res = await getAuth().api.signInAnonymous();
    expect(res?.user.id).toBeTruthy();
    const [row] = await db.select().from(users).where(eq(users.id, res!.user.id));
    expect(row).toMatchObject({ isAnonymous: true, role: "customer", status: "active" });
  });

  it("signing up from an anonymous session moves the guest's orders to the new account", async () => {
    const auth = getAuth();
    const anon = await auth.api.signInAnonymous({ returnHeaders: true });
    const anonId = anon.response!.user.id;
    await insertOrder(db, anonId);
    const cookie = anon.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    await auth.api.signUpEmail({
      headers: new Headers({ cookie }),
      body: { email: "linked@example.com", password: "correct horse battery", name: "L" } as never,
    });
    const newUser = await userRow("linked@example.com");
    const mine = await db.select().from(orders).where(eq(orders.userId, newUser.id));
    expect(mine).toHaveLength(1);
    expect(await db.select().from(users).where(eq(users.id, anonId))).toHaveLength(0);
  });
});
