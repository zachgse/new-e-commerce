import { describe, expect, it } from "vitest";
import { loginHref, loginUrl, safeNextPath, stripLoginParams } from "@/lib/auth/redirect";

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
  it("opens the dropdown on the home page with a safe next path", () => {
    expect(loginUrl("/checkout?a=1")).toBe("/?login=1&login_next=%2Fcheckout%3Fa%3D1");
  });
  it("omits next for root or unsafe targets", () => {
    expect(loginUrl("/")).toBe("/?login=1");
    expect(loginUrl("//evil.com")).toBe("/?login=1");
    expect(loginUrl("https://evil.com")).toBe("/?login=1");
    expect(loginUrl("")).toBe("/?login=1");
  });
});

describe("loginHref", () => {
  it("keeps the page's own params and replaces stale login params", () => {
    expect(loginHref("/checkout/success", "?order=abc&login=1&error=x", "/orders/1")).toBe(
      "/checkout/success?order=abc&login=1&login_next=%2Forders%2F1",
    );
  });
});

describe("stripLoginParams", () => {
  it("removes login params and the OAuth error only when the dropdown flag is present", () => {
    expect(stripLoginParams("?a=1&login=1&login_next=%2Fx&error=y")).toBe("?a=1");
    expect(stripLoginParams("?login=1")).toBe("");
    expect(stripLoginParams("?error=keep")).toBe("?error=keep");
  });
});
