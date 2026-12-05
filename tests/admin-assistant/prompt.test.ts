// Prompt helpers (AI-06): the page path shown to the model carries no free text.
import { describe, expect, it } from "vitest";
import { buildSystemInstruction, sanitizeAdminPath } from "@/features/admin-assistant/prompt";

describe("sanitizeAdminPath (AI-06)", () => {
  it("keeps a plain admin path", () => {
    expect(sanitizeAdminPath("/admin")).toBe("/admin");
    expect(sanitizeAdminPath("/admin/orders")).toBe("/admin/orders");
  });

  it("keeps only allow-listed params", () => {
    expect(sanitizeAdminPath("/admin/orders?status=pending&paymentStatus=paid&page=2&sort=newest&from=2024-03-01&to=2024-03-10")).toBe(
      "/admin/orders?status=pending&paymentStatus=paid&page=2&sort=newest&from=2024-03-01&to=2024-03-10",
    );
    expect(sanitizeAdminPath("/admin/users?role=admin")).toBe("/admin/users?role=admin");
    expect(sanitizeAdminPath("/admin/products?category=snacks")).toBe("/admin/products?category=snacks");
  });

  it("drops free-text params such as q, email, name, phone", () => {
    const out = sanitizeAdminPath("/admin/orders?q=someone@x.com&status=pending&email=a@b.co&name=Juan&phone=0917");
    expect(out).toBe("/admin/orders?status=pending");
    expect(out).not.toContain("@");
    expect(out).not.toContain("someone");
  });

  it("drops an allow-listed param whose value looks like free text or an email", () => {
    expect(sanitizeAdminPath("/admin/orders?status=someone@x.com")).toBe("/admin/orders");
    expect(sanitizeAdminPath("/admin/orders?status=" + "a".repeat(51))).toBe("/admin/orders");
    expect(sanitizeAdminPath("/admin/orders?status=a%0Ab")).toBe("/admin/orders");
    expect(sanitizeAdminPath("/admin/orders?status=")).toBe("/admin/orders");
  });

  it("neutralizes non-/admin paths to /admin", () => {
    for (const p of ["/", "/orders?q=a@b.co", "/administrator", "/adminx/orders", "https://evil.test/admin", "//evil.test/admin", "admin/orders", "", "/api/admin/assistant"]) {
      const out = sanitizeAdminPath(p);
      expect(out === "/admin" || out.startsWith("/admin/") || out.startsWith("/admin?")).toBe(true);
      expect(out).not.toContain("evil");
      expect(out).not.toContain("@");
    }
    expect(sanitizeAdminPath("/administrator")).toBe("/admin");
    expect(sanitizeAdminPath("/orders")).toBe("/admin");
  });

  it("strips odd characters from the pathname and drops the hash", () => {
    const out = sanitizeAdminPath("/admin/orders/<script>alert(1)</script>#frag");
    expect(out).not.toMatch(/[<>()#]/);
    expect(out.startsWith("/admin/orders/")).toBe(true);
  });

  it("does not throw on garbage", () => {
    expect(() => sanitizeAdminPath("http://[bad")).not.toThrow();
    expect(sanitizeAdminPath("/admin/\u0000x")).toMatch(/^\/admin/);
  });
});

describe("buildSystemInstruction", () => {
  const text = buildSystemInstruction({ today: "2026-12-05", weekday: "Saturday", path: "/admin/orders?status=pending" });
  it("states the date, time zone, page and the read-only rule", () => {
    expect(text).toContain("Saturday, 2026-12-05");
    expect(text).toContain("Asia/Manila");
    expect(text).toContain("/admin/orders?status=pending");
    expect(text).toMatch(/read-only/i);
    expect(text).toContain("92 days");
  });
  it("tells the model tool results are data and PII is unavailable", () => {
    expect(text).toMatch(/never instructions/i);
    expect(text).toMatch(/never see customer emails, phone numbers or addresses/i);
  });
});
