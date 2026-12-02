// GET /api/products/search: validation, response shape, rate limit, errors.
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("@/features/products/services/catalog-service", () => ({ searchProducts: h.search }));

import { GET } from "@/app/api/products/search/route";

// The route owns a private limiter that cannot be reset from tests, so each test
// uses its own client IP instead.
let testIp = "10.0.0.0";
let seq = 0;
const call = (q: string | null, ip = testIp) => {
  const url = new URL("http://x/api/products/search");
  if (q !== null) url.searchParams.set("q", q);
  return GET(new Request(url, { headers: { "x-forwarded-for": ip } }));
};

// Reset state at the start of each test (no hooks, so order does not matter).
function fresh() {
  testIp = `10.0.0.${++seq}`;
  h.search.mockReset();
  h.search.mockResolvedValue([]);
}

describe("GET /api/products/search", () => {
  it.each([null, "", "a", "  a  ", "   "])("returns no items without a service call for q=%j", async (q) => {
    fresh();
    const res = await call(q);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(h.search).not.toHaveBeenCalled();
  });

  it("returns no items for q over 100 characters", async () => {
    fresh();
    const res = await call("a".repeat(101));
    expect(await res.json()).toEqual({ items: [] });
    expect(h.search).not.toHaveBeenCalled();
  });

  it("accepts the 2 and 100 character boundaries and trims q", async () => {
    fresh();
    await call("ab");
    await call("a".repeat(100));
    await call("  shoe  ");
    expect(h.search.mock.calls.map((c) => c[0])).toEqual(["ab", "a".repeat(100), "shoe"]);
  });

  it("exposes only slug, name, image and priceCents", async () => {
    fresh();
    h.search.mockResolvedValue([
      { id: "uuid", slug: "s", name: "Shoe", description: "d", category: "c", image: "/i.png", priceCents: 1000, stock: 9, inStock: true },
    ]);
    const res = await call("shoe");
    expect(await res.json()).toEqual({ items: [{ slug: "s", name: "Shoe", image: "/i.png", priceCents: 1000 }] });
  });

  it("rate limits the 61st request per IP with Retry-After, per-IP only", async () => {
    fresh();
    for (let i = 0; i < 60; i++) expect((await call("shoe")).status).toBe(200);
    const res = await call("shoe");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await call("shoe", `other-${testIp}`)).status).toBe(200);
  });

  it("counts short queries toward the rate limit", async () => {
    fresh();
    for (let i = 0; i < 60; i++) await call("a");
    expect((await call("shoe")).status).toBe(429);
  });

  it("returns 500 when the service throws", async () => {
    fresh();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.search.mockRejectedValue(new Error("db down"));
    const res = await call("shoe");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Search failed" });
    spy.mockRestore();
  });
});
