// adminLoginUrl + adminLoginSchema + proxy redirect + requireAdminPage redirect.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { adminLoginUrl } from "@/lib/auth/redirect";
import { adminLoginSchema } from "@/lib/auth/schemas";
import { proxy, config } from "@/proxy";

describe("adminLoginUrl", () => {
  it("encodes a safe next path", () => {
    expect(adminLoginUrl("/admin/products")).toBe("/admin-login?next=%2Fadmin%2Fproducts");
    expect(adminLoginUrl("/admin/orders?status=pending")).toBe(
      "/admin-login?next=%2Fadmin%2Forders%3Fstatus%3Dpending",
    );
  });
  it("plain /admin -> plain /admin-login", () => {
    expect(adminLoginUrl("/admin")).toBe("/admin-login");
  });
  it.each([["//evil.com"], ["https://evil.com"], ["/\\evil.com"], ["/a\nb"], ["javascript:alert(1)"], [""]])(
    "drops unsafe target %j",
    (v) => {
      expect(adminLoginUrl(v)).toBe("/admin-login");
    },
  );
});

describe("adminLoginSchema", () => {
  it("trims and lowercases email", () => {
    const r = adminLoginSchema.parse({ email: "  Admin@Example.COM ", password: "x" });
    expect(r.email).toBe("admin@example.com");
  });
  it.each([
    [{ email: "", password: "x" }],
    [{ email: "   ", password: "x" }],
    [{ email: "not-an-email", password: "x" }],
    [{ email: "a@b.co", password: "" }],
    [{ email: "a@b.co" }],
    [{ password: "x" }],
    [{ email: "a@b.co", password: "x".repeat(129) }],
    [{ email: `${"a".repeat(260)}@b.co`, password: "x" }],
  ])("rejects %j", (input) => {
    expect(adminLoginSchema.safeParse(input).success).toBe(false);
  });
  it("accepts a 128-char password", () => {
    expect(adminLoginSchema.safeParse({ email: "a@b.co", password: "x".repeat(128) }).success).toBe(true);
  });
});

describe("proxy (optimistic admin gate)", () => {
  it("matches only /admin routes", () => {
    expect(config.matcher).toEqual(["/admin/:path*"]);
  });
  it("no session cookie -> redirect to admin login with next", () => {
    const res = proxy(new NextRequest("http://localhost:3000/admin/products"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname + loc.search).toBe("/admin-login?next=%2Fadmin%2Fproducts");
  });
  it("keeps the query string in next", () => {
    const res = proxy(new NextRequest("http://localhost:3000/admin/orders?status=pending"));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname + loc.search).toBe("/admin-login?next=%2Fadmin%2Forders%3Fstatus%3Dpending");
  });
  it("/admin itself -> plain /admin-login", () => {
    const loc = new URL(proxy(new NextRequest("http://localhost:3000/admin")).headers.get("location")!);
    expect(loc.pathname + loc.search).toBe("/admin-login");
  });
  it("with a session cookie -> passes through", () => {
    const res = proxy(
      new NextRequest("http://localhost:3000/admin/products", {
        headers: { cookie: "better-auth.session_token=abc.def" },
      }),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

// requireAdminPage: mocked like session.test.ts, but redirect/notFound throw sentinels.
const h = vi.hoisted(() => ({ user: null as null | Record<string, unknown> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/server", () => ({
  getAuth: () => ({
    api: { getSession: async () => (h.user ? { user: { id: h.user.id } } : null) },
  }),
}));
vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.user ? [h.user] : []) }) }) }),
  },
}));

import { requireAdminPage } from "@/lib/auth/session";

describe("requireAdminPage", () => {
  beforeEach(() => {
    h.user = null;
  });
  const u = (over: Record<string, unknown>) => ({
    id: "u1",
    email: "a@b.co",
    role: "admin",
    status: "active",
    isAnonymous: false,
    ...over,
  });

  it("unauthenticated -> admin login with next", async () => {
    await expect(requireAdminPage("/admin/products")).rejects.toThrow(
      "REDIRECT:/admin-login?next=%2Fadmin%2Fproducts",
    );
  });
  it("unauthenticated at /admin -> plain admin login", async () => {
    await expect(requireAdminPage()).rejects.toThrow("REDIRECT:/admin-login");
  });
  it("anonymous guest -> admin login", async () => {
    h.user = u({ isAnonymous: true });
    await expect(requireAdminPage("/admin")).rejects.toThrow("REDIRECT:/admin-login");
  });
  it("inactive admin -> admin login", async () => {
    h.user = u({ status: "inactive" });
    await expect(requireAdminPage("/admin")).rejects.toThrow("REDIRECT:/admin-login");
  });
  it("signed-in customer -> 404", async () => {
    h.user = u({ role: "customer" });
    await expect(requireAdminPage("/admin")).rejects.toThrow("NOT_FOUND");
  });
  it("active admin passes", async () => {
    h.user = u({});
    await expect(requireAdminPage("/admin")).resolves.toMatchObject({ role: "admin" });
  });
});
