// USER-07 / AUTH-* (OAuth-only sign-in, D3): the REAL Better Auth instance from lib/auth/server.ts,
// run against PGlite. Only the db handle, env, and next/headers cookies are replaced; no network is used.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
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
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret",
    FACEBOOK_CLIENT_ID: "facebook-id",
    FACEBOOK_CLIENT_SECRET: "facebook-secret",
  }),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => undefined, get: () => undefined, getAll: () => [] }),
}));

import { handleOAuthUserInfo } from "better-auth/oauth2";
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

type Ctx = {
  internalAdapter: {
    createUser: (data: Record<string, unknown>) => Promise<{ id: string }>;
    createSession: (userId: string) => Promise<unknown>;
    updateUser: (id: string, data: Record<string, unknown>) => Promise<unknown>;
    deleteUser: (id: string) => Promise<unknown>;
  };
  options: {
    socialProviders?: Record<
      string,
      { clientId?: string; mapProfileToUser?: (p: Record<string, unknown>) => Record<string, unknown> }
    >;
    account?: { accountLinking?: { enabled?: boolean; trustedProviders?: string[] } };
    plugins?: { id: string; options?: { onLinkAccount?: (a: unknown) => Promise<void> } }[];
  };
};
const getCtx = async () => (await getAuth().$context) as unknown as Ctx;

/** Mirrors what the OAuth callback does when it creates a user from a provider profile. */
async function createOAuthUser(data: Record<string, unknown>) {
  const ctx = await getCtx();
  return ctx.internalAdapter.createUser({ name: "O Auth", emailVerified: true, ...data });
}

const cookieOf = (hd: Headers) => hd.getSetCookie().map((c) => c.split(";")[0]).join("; ");

async function guestHeaders() {
  const anon = await getAuth().api.signInAnonymous({ returnHeaders: true });
  return { id: anon.response!.user.id, headers: new Headers({ cookie: cookieOf(anon.headers) }) };
}

describe("OAuth-only configuration (AUTH-01, D3)", () => {
  it("google and facebook are configured; only google is trusted for account linking", async () => {
    const { options } = await getCtx();
    expect(Object.keys(options.socialProviders ?? {}).sort()).toEqual(["facebook", "google"]);
    expect(options.socialProviders?.google.clientId).toBe("google-id");
    expect(options.socialProviders?.facebook.clientId).toBe("facebook-id");
    expect(options.account?.accountLinking?.enabled).toBe(true);
    expect(options.account?.accountLinking?.trustedProviders).toEqual(["google"]);
    expect(options.account?.accountLinking?.trustedProviders).not.toContain("facebook");
  });

  it("mapProfileToUser maps first/last names for google and facebook, defaulting to empty", async () => {
    const { options } = await getCtx();
    const g = options.socialProviders!.google.mapProfileToUser!;
    const f = options.socialProviders!.facebook.mapProfileToUser!;
    expect(g({ given_name: "Ann", family_name: "Lee" })).toEqual({ firstName: "Ann", lastName: "Lee" });
    expect(g({})).toEqual({ firstName: "", lastName: "" });
    expect(f({ first_name: "Bob", last_name: "Cruz" })).toEqual({ firstName: "Bob", lastName: "Cruz" });
    expect(f({})).toEqual({ firstName: "", lastName: "" });
  });

  it("email/password endpoints are disabled and create no user", async () => {
    const api = getAuth().api as unknown as Record<string, ((a: unknown) => Promise<unknown>) | undefined>;
    for (const name of ["signUpEmail", "signInEmail"]) {
      const fn = api[name];
      if (!fn) continue; // absent is also acceptable
      await expect(
        fn({ body: { email: "pw@example.com", password: "correct horse battery", name: "P" } }),
      ).rejects.toThrow();
    }
    expect(await userRow("pw@example.com")).toBeUndefined();
  });
});

describe("user create hook: OAuth users can never be admin (USER-07)", () => {
  it("is a customer, active, with lowercased email, even if role admin is supplied", async () => {
    await createOAuthUser({ email: "Evil@Example.COM", role: "admin", status: "inactive" });
    expect(await userRow("evil@example.com")).toMatchObject({ role: "customer", status: "active" });
  });

  it("a plain profile is a customer, active, with mapped names", async () => {
    await createOAuthUser({ email: "plain@example.com", firstName: "Ann", lastName: "Lee" });
    expect(await userRow("plain@example.com")).toMatchObject({
      role: "customer",
      status: "active",
      firstName: "Ann",
      lastName: "Lee",
    });
  });

  it("blank or missing email is rejected with EMAIL_REQUIRED and no row is written", async () => {
    for (const email of ["", "   ", undefined]) {
      await expect(createOAuthUser({ email })).rejects.toMatchObject({
        body: { code: "EMAIL_REQUIRED" },
      });
    }
    expect(await db.select().from(users)).toHaveLength(0);
  });
});

describe("update-user cannot change role/status (USER-07)", () => {
  it("role/status in an update-user body are refused and nothing changes; normal fields still update", async () => {
    const auth = getAuth();
    const { id, headers } = await guestHeaders();
    await expect(auth.api.updateUser({ headers, body: { role: "admin" } as never })).rejects.toThrow(
      /not allowed/i,
    );
    await expect(
      auth.api.updateUser({ headers, body: { status: "inactive", name: "Renamed" } as never }),
    ).rejects.toThrow(/not allowed/i);
    expect((await db.select().from(users).where(eq(users.id, id)))[0]).toMatchObject({
      role: "customer",
      status: "active",
    });
    await auth.api.updateUser({ headers, body: { name: "Renamed", firstName: "Ann" } as never });
    expect((await db.select().from(users).where(eq(users.id, id)))[0]).toMatchObject({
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
    const ctx = await getCtx();
    await ctx.internalAdapter.updateUser(u.id, { role: "admin", status: "inactive", name: "Hooked" });
    expect(await userRow("hook@example.com")).toMatchObject({ role: "customer", status: "active", name: "Hooked" });
  });
});

describe("deactivated users cannot get a session (USER-05)", () => {
  it("inactive user is refused with FORBIDDEN / ACCOUNT_DEACTIVATED; reactivating restores access", async () => {
    const ctx = await getCtx();
    const u = await createOAuthUser({ email: "gone@example.com" });
    await db.update(users).set({ status: "inactive" }).where(eq(users.id, u.id));
    await expect(ctx.internalAdapter.createSession(u.id)).rejects.toMatchObject({
      status: "FORBIDDEN",
      body: { code: "ACCOUNT_DEACTIVATED" },
    });
    await db.update(users).set({ status: "active" }).where(eq(users.id, u.id));
    await expect(ctx.internalAdapter.createSession(u.id)).resolves.toBeTruthy();
  });
});

describe("guest (anonymous) users (D11)", () => {
  it("anonymous sign-in creates a customer flagged anonymous (guest email passes the email check)", async () => {
    const res = await getAuth().api.signInAnonymous();
    expect(res?.user.id).toBeTruthy();
    const [row] = await db.select().from(users).where(eq(users.id, res!.user.id));
    expect(row).toMatchObject({ isAnonymous: true, role: "customer", status: "active" });
    expect(row.email).toMatch(/@guest\.pasabuy\.local$/);
  });

  // A full OAuth callback needs a live provider, so the plugin's configured onLinkAccount is
  // taken from the real auth options and invoked directly; the plugin's follow-up cleanup
  // (deleting the anonymous user) is then replayed through the real internalAdapter.
  it("linking a guest to a new OAuth user moves the guest's orders, then the guest can be deleted", async () => {
    const ctx = await getCtx();
    const anonId = (await getAuth().api.signInAnonymous())!.user.id;
    const o = await insertOrder(db, anonId);
    const real = await createOAuthUser({ email: "linked@example.com" });
    const onLink = ctx.options.plugins!.find((p) => p.id === "anonymous")!.options!.onLinkAccount!;
    await onLink({
      anonymousUser: { user: { id: anonId }, session: {} },
      newUser: { user: { id: real.id }, session: {} },
      ctx: {},
    });
    const mine = await db.select().from(orders).where(eq(orders.userId, real.id));
    expect(mine.map((r) => r.id)).toEqual([o.id]);
    await ctx.internalAdapter.deleteUser(anonId);
    expect(await db.select().from(users).where(eq(users.id, anonId))).toHaveLength(0);
    expect(await db.select().from(orders).where(eq(orders.id, o.id))).toHaveLength(1);
  });

  it("only the linked guest's orders move; other users' orders are untouched", async () => {
    const ctx = await getCtx();
    const anonId = (await getAuth().api.signInAnonymous())!.user.id;
    const other = await insertUser(db, { email: "other@example.com" });
    const otherOrder = await insertOrder(db, other.id);
    const real = await createOAuthUser({ email: "linked2@example.com" });
    const onLink = ctx.options.plugins!.find((p) => p.id === "anonymous")!.options!.onLinkAccount!;
    await onLink({ anonymousUser: { user: { id: anonId } }, newUser: { user: { id: real.id } }, ctx: {} });
    const [row] = await db.select().from(orders).where(eq(orders.id, otherOrder.id));
    expect(row.userId).toBe(other.id);
  });

  it("a colliding idempotency key is nulled, the rest move, and the target's order is unchanged", async () => {
    const ctx = await getCtx();
    const anonId = (await getAuth().api.signInAnonymous())!.user.id;
    const real = await createOAuthUser({ email: "collide@example.com" });
    const target = await insertOrder(db, real.id, { idempotencyKey: "K" });
    const clash = await insertOrder(db, anonId, { idempotencyKey: "K" });
    const keep = await insertOrder(db, anonId, { idempotencyKey: "K2" });
    const onLink = ctx.options.plugins!.find((p) => p.id === "anonymous")!.options!.onLinkAccount!;
    await expect(
      onLink({ anonymousUser: { user: { id: anonId } }, newUser: { user: { id: real.id } }, ctx: {} }),
    ).resolves.toBeUndefined();
    const rows = await db.select().from(orders);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(rows.every((r) => r.userId === real.id)).toBe(true);
    expect(by(clash.id).idempotencyKey).toBeNull();
    expect(by(keep.id).idempotencyKey).toBe("K2");
    expect(by(target.id)).toMatchObject({ idempotencyKey: "K", userId: real.id });
  });
});

describe("untrusted provider cannot link into an existing account (account_not_linked)", () => {
  // Calls Better Auth's real handleOAuthUserInfo (used by the OAuth callback) with a fake
  // provider profile, so no network is needed.
  const attempt = async (providerId: string, emailVerified: boolean) => {
    const ctx = await getAuth().$context;
    return handleOAuthUserInfo({ context: ctx } as never, {
      userInfo: { id: providerId + "-sub", email: "victim@example.com", name: "Attacker", emailVerified },
      account: { providerId, accountId: providerId + "-sub" },
    } as never);
  };

  it("facebook (emailVerified false) hitting an existing email is refused; no account is linked", async () => {
    await createOAuthUser({ email: "victim@example.com" });
    const res = await attempt("facebook", false);
    expect(res.error).toBe("account not linked");
    expect(res.data).toBeNull();
    const accts = await db.execute(sql`select count(*)::int as n from accounts`);
    expect((accts.rows[0] as { n: number }).n).toBe(0);
    expect(await db.select().from(users)).toHaveLength(1);
  });
});
