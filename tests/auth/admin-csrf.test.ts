// Cross-site form CSRF on /sign-in/email must be role-independent (AUTH-03, USER-07).
// Better Auth disables its origin/CSRF checks when NODE_ENV === "test" (read at module load),
// so NODE_ENV is stubbed to "production" before any import to exercise the real check.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "better-auth/crypto";
import { createTestDb } from "@/lib/db/testing";
import { accounts } from "@/lib/db/schema";
import { insertUser, truncateAll, type TestDb } from "../helpers/db";

const h = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "");
  return { db: undefined as unknown };
});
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

async function makeUser(email: string, role: "admin" | "customer") {
  const u = await insertUser(db, { email, role, emailVerified: true });
  await db.insert(accounts).values({
    providerId: "credential",
    accountId: u.id,
    userId: u.id,
    password: await hashPassword(PASSWORD),
  });
}

const send = (email: string, headers: Record<string, string>) =>
  getAuth().handler(
    new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );

const EMAILS = ["admin@example.com", "cust@example.com", "nobody@example.com"];

describe("cross-site form CSRF is role-independent", () => {
  it("Sec-Fetch-Site: cross-site + Sec-Fetch-Mode: navigate gives the same 403 for admin, customer, unknown", async () => {
    await makeUser("admin@example.com", "admin");
    await makeUser("cust@example.com", "customer");
    const results: { status: number; body: unknown }[] = [];
    for (const email of EMAILS) {
      const res = await send(email, {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      });
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie().join(";")).not.toMatch(/session_token/);
      results.push({ status: res.status, body: await res.json() });
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it("untrusted Origin gives the same response for admin, customer, unknown", async () => {
    await makeUser("admin@example.com", "admin");
    await makeUser("cust@example.com", "customer");
    const results: { status: number; body: unknown }[] = [];
    for (const email of EMAILS) {
      const res = await send(email, { origin: "http://evil.example" });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.headers.getSetCookie().join(";")).not.toMatch(/session_token/);
      results.push({ status: res.status, body: await res.json() });
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });
  // Same-origin success is covered in admin-password.test.ts (production mode also enables the
  // rate limiter, which would 429 a third request from the same keyless client here).
});
