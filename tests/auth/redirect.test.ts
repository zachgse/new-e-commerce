import { describe, expect, it } from "vitest";
import { loginUrl, safeNextPath } from "@/lib/auth/redirect";

describe("safeNextPath (AUTH-04 open-redirect protection)", () => {
  it("keeps relative paths and query strings", () => {
    expect(safeNextPath("/orders")).toBe("/orders");
    expect(safeNextPath("/products?category=a&page=2")).toBe("/products?category=a&page=2");
    expect(safeNextPath("/a/b#frag")).toBe("/a/b#frag");
  });

  it.each([
    ["//evil.com"],
    ["https://evil.com"],
    ["http://evil.com/x"],
    ["/\\evil.com"],
    ["/ok\\evil"],
    ["javascript:alert(1)"],
    ["evil.com"],
    ["/a\nb"],
    ["/a\tb"],
    [""],
  ])("rejects %j -> fallback", (input) => {
    expect(safeNextPath(input)).toBe("/");
    expect(safeNextPath(input, "/home")).toBe("/home");
  });

  it("falls back for null/undefined/non-string", () => {
    expect(safeNextPath(undefined)).toBe("/");
    expect(safeNextPath(null, "/x")).toBe("/x");
    expect(safeNextPath(123 as unknown as string)).toBe("/");
  });
});

describe("loginUrl", () => {
  it("encodes a safe next path", () => {
    expect(loginUrl("/checkout?a=1")).toBe("/login?next=%2Fcheckout%3Fa%3D1");
  });
  it("omits next for root or unsafe targets", () => {
    expect(loginUrl("/")).toBe("/login");
    expect(loginUrl("//evil.com")).toBe("/login");
    expect(loginUrl("https://evil.com")).toBe("/login");
    expect(loginUrl("")).toBe("/login");
  });
});
