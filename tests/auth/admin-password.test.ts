// Admin email+password sign-in (decision: customers OAuth/guest only; admins also password at /admin-login).
// REAL Better Auth from lib/auth/server.ts against PGlite; credential rows are written exactly as scripts/seed.ts does.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { createTestDb } from "@/lib/db/testing";
import { accounts, users } from "@/lib/db/schema";
import { insertUser, truncateAll, type TestDb } from "../helpers/db";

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

const PASSWORD = "S3cret-pass-phrase";

/** Same row shape as scripts/seed.ts. */
async function addCredential(userId: string, password = PASSWORD) {
  await db.insert(accounts).values({
    providerId: "credential",
    accountId: userId,
    userId,
    password: await hashPassword(password),
  });
}

async function makeUser(over: Partial<typeof users.$inferInsert>, password = PASSWORD) {
  const u = await insertUser(db, { emailVerified: true, ...over });
  await addCredential(u.id, password);
  return u;
}

const post = (path: string, body: unknown) =>
  getAuth().handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify(body),
    }),
  );

const signIn = (email: string, password: string) => post("/sign-in/email", { email, password });

async function expectRefused(res: Response) {
  expect(res.status).toBe(401);
  const body = (await res.json()) as { code?: string; message?: string };
  expect(body.code).toBe("INVALID_EMAIL_OR_PASSWORD");
  expect(res.headers.getSetCookie().join(";")).not.toMatch(/session_token/);
  return body;
}

describe("admin password sign-in succeeds (AUTH-01)", () => {
  it("seed-format credential row verifies and returns a session", async () => {
    const admin = await makeUser({ email: "admin@example.com", role: "admin" });
    const res = await signIn("admin@example.com", PASSWORD);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } };
    expect(body.user.id).toBe(admin.id);
    expect(res.headers.getSetCookie().join(";")).toMatch(/session_token=/);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const session = await getAuth().api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.id).toBe(admin.id);
  });

  // Raw whitespace-padded email gets the same generic 401 as any refusal (no admin-only 400 oracle);
  // the admin form trims first via adminLoginSchema (covered in admin-login.test.ts).
  it("raw whitespace-padded email gets 401 INVALID_EMAIL_OR_PASSWORD and no session", async () => {
    await makeUser({ email: "admin@example.com", role: "admin" });
    await expectRefused(await signIn("  admin@example.com  ", PASSWORD));
  });

  it("succeeds with rememberMe: true and a same-origin string callbackURL", async () => {
    await makeUser({ email: "admin@example.com", role: "admin" });
    const res = await post("/sign-in/email", {
      email: "admin@example.com",
      password: PASSWORD,
      rememberMe: true,
      callbackURL: "/admin",
    });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join(";")).toMatch(/session_token=/);
  });

  it.each([["ADMIN@Example.COM"], ["Admin@example.com"]])(
    "email variant %j succeeds",
    async (variant) => {
      await makeUser({ email: "admin@example.com", role: "admin" });
      const res = await signIn(variant, PASSWORD);
      expect(res.status).toBe(200);
    },
  );
});

describe("refusals share one 401 INVALID_EMAIL_OR_PASSWORD (AUTH-03, USER-07)", () => {
  it("wrong password for admin", async () => {
    await makeUser({ email: "admin@example.com", role: "admin" });
    await expectRefused(await signIn("admin@example.com", "wrong-password"));
  });

  it("customer with a credential row and the correct password", async () => {
    await makeUser({ email: "cust@example.com", role: "customer" });
    await expectRefused(await signIn("cust@example.com", PASSWORD));
  });

  it("inactive admin with the correct password", async () => {
    await makeUser({ email: "off@example.com", role: "admin", status: "inactive" });
    await expectRefused(await signIn("off@example.com", PASSWORD));
  });

  it("demoted ex-admin with a leftover credential row", async () => {
    const u = await makeUser({ email: "ex@example.com", role: "admin" });
    expect((await signIn("ex@example.com", PASSWORD)).status).toBe(200);
    await db.update(users).set({ role: "customer" }).where(eq(users.id, u.id));
    await expectRefused(await signIn("ex@example.com", PASSWORD));
  });

  it("anonymous admin-role user is refused", async () => {
    await makeUser({ email: "anon@example.com", role: "admin", isAnonymous: true });
    await expectRefused(await signIn("anon@example.com", PASSWORD));
  });

  it("unknown email", async () => {
    await expectRefused(await signIn("nobody@example.com", PASSWORD));
  });

  it("refusal bodies are identical across reasons (no role/account probing)", async () => {
    await makeUser({ email: "admin@example.com", role: "admin" });
    await makeUser({ email: "cust@example.com", role: "customer" });
    const a = await expectRefused(await signIn("admin@example.com", "bad"));
    const b = await expectRefused(await signIn("cust@example.com", PASSWORD));
    const c = await expectRefused(await signIn("nobody@example.com", "bad"));
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });
});

describe("malformed input gives no admin/non-admin difference (AUTH-03, USER-07)", () => {
  const cases: [string, (email: string) => Record<string, unknown>][] = [
    ["padded email", (email) => ({ email: `  ${email}  `, password: PASSWORD })],
    ["129-char password", (email) => ({ email, password: "a".repeat(129) })],
    ["non-string email (number)", () => ({ email: 12345, password: PASSWORD })],
    ["non-string password", (email) => ({ email, password: 12345 })],
    ["callbackURL: 0", (email) => ({ email, password: PASSWORD, callbackURL: 0 })],
    ["callbackURL: null", (email) => ({ email, password: PASSWORD, callbackURL: null })],
    ["rememberMe: \"true\"", (email) => ({ email, password: PASSWORD, rememberMe: "true" })],
  ];

  it.each(cases)("%s: identical 401 for admin, customer, unknown", async (_name, build) => {
    await makeUser({ email: "admin@example.com", role: "admin" });
    await makeUser({ email: "cust@example.com", role: "customer" });
    const results: { status: number; body: unknown }[] = [];
    for (const email of ["admin@example.com", "cust@example.com", "nobody@example.com"]) {
      const res = await post("/sign-in/email", build(email));
      expect(res.status).toBe(401);
      expect(res.headers.getSetCookie().join(";")).not.toMatch(/session_token/);
      results.push({ status: res.status, body: await res.json() });
    }
    expect((results[0].body as { code?: string }).code).toBe("INVALID_EMAIL_OR_PASSWORD");
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  // Cross-site form CSRF parity lives in admin-csrf.test.ts: Better Auth skips CSRF when NODE_ENV=test.
});

describe("unused password endpoints are disabled (404) and sign-up creates no user", () => {
  it.each([
    ["/sign-up/email", { email: "new@example.com", password: "password12345", name: "N" }],
    ["/request-password-reset", { email: "admin@example.com" }],
    ["/reset-password", { newPassword: "password12345", token: "x" }],
    ["/change-password", { currentPassword: "a", newPassword: "password12345" }],
    ["/verify-password", { password: PASSWORD }],
  ])("%s -> 404", async (path, body) => {
    const res = await post(path, body);
    expect(res.status).toBe(404);
  });

  it("sign-up cannot create a user", async () => {
    await post("/sign-up/email", { email: "new@example.com", password: "password12345", name: "N" });
    expect(await db.select().from(users).where(eq(users.email, "new@example.com"))).toHaveLength(0);
  });
});
