import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { users } from "@/lib/db/schema";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { insertUser, truncateAll, type TestDb } from "../helpers/db";

const h = vi.hoisted(() => ({
  db: null as unknown,
  sessionUserId: null as string | null,
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn, // no per-request memoization in unit tests
}));
vi.mock("@/lib/auth/server", () => ({
  getAuth: () => ({
    api: {
      // The session payload deliberately claims role "admin"; the code must ignore it.
      getSession: async () =>
        h.sessionUserId ? { user: { id: h.sessionUserId, role: "admin" } } : null,
    },
  }),
}));
vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));

import {
  getCurrentUser,
  requireAdmin,
  requireRegisteredUser,
  requireUser,
} from "@/lib/auth/session";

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
  h.sessionUserId = null;
});

const signIn = (id: string) => {
  h.sessionUserId = id;
};

describe("getCurrentUser / requireUser (AUTH-02)", () => {
  it("unauthenticated -> null / UnauthorizedError", async () => {
    expect(await getCurrentUser()).toBeNull();
    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(requireRegisteredUser()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(requireAdmin()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("session pointing at a missing user row -> unauthorized", async () => {
    signIn("00000000-0000-0000-0000-000000000000");
    await expect(requireUser()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("active customer passes requireUser", async () => {
    const u = await insertUser(db, { role: "customer" });
    signIn(u.id);
    expect((await requireUser()).id).toBe(u.id);
  });
});

describe("anonymous guests (D11)", () => {
  it("allowed by requireUser, rejected by requireRegisteredUser and requireAdmin", async () => {
    const u = await insertUser(db, { isAnonymous: true });
    signIn(u.id);
    expect((await requireUser()).isAnonymous).toBe(true);
    await expect(requireRegisteredUser()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(requireAdmin()).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("inactive users (AUTH-05)", () => {
  it("inactive -> ForbiddenError on every guard", async () => {
    const u = await insertUser(db, { status: "inactive", role: "admin" });
    signIn(u.id);
    await expect(requireUser()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireRegisteredUser()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireAdmin()).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("requireAdmin (AUTH-03, USER-07)", () => {
  it("customer -> ForbiddenError", async () => {
    const u = await insertUser(db, { role: "customer" });
    signIn(u.id);
    await expect(requireAdmin()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("admin passes", async () => {
    const u = await insertUser(db, { role: "admin" });
    signIn(u.id);
    expect((await requireAdmin()).role).toBe("admin");
  });

  it("role is re-read from DB: session claims admin, DB says customer -> rejected", async () => {
    const u = await insertUser(db, { role: "customer" });
    signIn(u.id);
    await expect(requireAdmin()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("demotion takes effect immediately", async () => {
    const u = await insertUser(db, { role: "admin" });
    signIn(u.id);
    await expect(requireAdmin()).resolves.toBeTruthy();
    await db.update(users).set({ role: "customer" }).where(eq(users.id, u.id));
    await expect(requireAdmin()).rejects.toBeInstanceOf(ForbiddenError);
  });
});
