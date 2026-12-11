// Public PSGC route handlers (D19).
import { describe, expect, it } from "vitest";
import { GET as getAreasRoute } from "@/app/api/locations/route";
import { GET as getBarangaysRoute } from "@/app/api/locations/barangays/route";

const req = (qs: string) => new Request(`http://localhost/api/locations/barangays${qs}`);

describe("GET /api/locations", () => {
  it("returns 200 with all areas and a public Cache-Control", async () => {
    const res = getAreasRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toMatch(/public/);
    expect(res.headers.get("Cache-Control")).toMatch(/max-age=\d+/);
    const body = await res.json();
    expect(body.regions).toHaveLength(18);
    expect(body.cities).toHaveLength(1655);
    expect(body.provinces.length).toBeGreaterThan(0);
  });
});

describe("GET /api/locations/barangays", () => {
  it("returns 200 with the barangays of a known city and a public Cache-Control", async () => {
    const res = await getBarangaysRoute(req("?city=1380601"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toMatch(/public/);
    const body = await res.json();
    expect(body.city).toBe("1380601");
    expect(body.barangays[0]).toEqual({ code: "1380601001", name: "Barangay 1" });
  });

  it.each([
    ["missing city", ""],
    ["empty city", "?city="],
    ["too short", "?city=123"],
    ["too long", "?city=13806011"],
    ["non-numeric", "?city=abcdefg"],
    ["injection-looking", "?city=..%2F..%2Fx"],
  ])("returns 400 for %s, without caching", async (_l, qs) => {
    const res = await getBarangaysRoute(req(qs));
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
    expect(res.headers.get("Cache-Control") ?? "").not.toMatch(/public/);
  });

  it("returns 404 for a well-formed but unknown city, without caching", async () => {
    const res = await getBarangaysRoute(req("?city=9999999"));
    expect(res.status).toBe(404);
    expect(await res.json()).toHaveProperty("error");
    expect(res.headers.get("Cache-Control") ?? "").not.toMatch(/public/);
  });
});
