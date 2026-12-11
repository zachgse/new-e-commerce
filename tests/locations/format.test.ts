// Address composer (D19, ORD-08, ORD-13).
import { describe, expect, it } from "vitest";
import { formatShippingAddress } from "@/features/locations/format";
import { getAreas, getBarangays, resolveBarangay } from "@/features/locations/service";
import { shippingSchema } from "@/features/orders/schemas";
import type { ResolvedBarangay } from "@/features/locations/types";

const place = (over: Partial<ResolvedBarangay>): ResolvedBarangay => ({
  region: "Region R",
  province: "Province P",
  city: "City C",
  barangay: "Poblacion",
  independentCity: false,
  ...over,
});

describe("formatShippingAddress (D19)", () => {
  it("puts the specific address on line 1 and Brgy. / city / province / region on line 2", () => {
    expect(formatShippingAddress("12 Main St", place({}))).toBe("12 Main St\nBrgy. Poblacion, City C, Province P, Region R");
  });

  it("trims the specific address", () => {
    expect(formatShippingAddress("  12 Main St \n", place({}))).toMatch(/^12 Main St\nBrgy\./);
  });

  it("Manila district: province 'City of Manila' stays because the district name differs", async () => {
    const p = (await resolveBarangay("1380601001"))!;
    expect(formatShippingAddress("5 Juan Luna St", p)).toBe(
      "5 Juan Luna St\nBarangay 1, Tondo I/II, City of Manila, National Capital Region (NCR)",
    );
  });

  it("independent city is not repeated when the city equals the province", async () => {
    const makati = getAreas().cities.find((c) => c.name === "City of Makati")!;
    const b = (await getBarangays(makati.code))![0];
    const p = (await resolveBarangay(b.code))!;
    expect(p.independentCity).toBe(true);
    const text = formatShippingAddress("1 Ayala Ave", p);
    expect(text.match(/City of Makati/g)).toHaveLength(1);
    expect(text).toBe(`1 Ayala Ave\nBrgy. ${b.name}, City of Makati, National Capital Region (NCR)`);
  });

  it("a province that is not independent keeps city and province even when they share a name (Quezon, Quezon)", async () => {
    const p = (await resolveBarangay("0405637001"))!;
    expect(formatShippingAddress("Km 5", p)).toBe("Km 5\nBrgy. Apad, Quezon, Quezon, Region IV-A (CALABARZON)");
  });

  it("an independent city whose name differs from the province is kept", () => {
    const text = formatShippingAddress("x1", place({ independentCity: true, province: "Prov", city: "Other" }));
    expect(text).toBe("x1\nBrgy. Poblacion, Other, Prov, Region R");
  });

  it.each([
    ["Barangay 1", "Barangay 1"],
    ["barangay 7", "barangay 7"],
    ["Brgy. 12", "Brgy. 12"],
    ["Brgy 12", "Brgy 12"],
    ["Barangay", "Barangay"],
  ])("does not double the prefix of %s", (name, shown) => {
    expect(formatShippingAddress("x1", place({ barangay: name }))).toBe(`x1\n${shown}, City C, Province P, Region R`);
  });

  it("adds the prefix to a name that merely starts with those letters (Barangayan)", () => {
    expect(formatShippingAddress("x1", place({ barangay: "Barangayan" }))).toContain("Brgy. Barangayan,");
  });

  it("longest possible address (300-char specific + longest place names) is <= 500 and passes shippingSchema", async () => {
    const areas = getAreas();
    const region = new Map(areas.regions.map((r) => [r.code, r.name]));
    let longest = "";
    for (const c of areas.cities) {
      for (const b of (await getBarangays(c.code)) ?? []) {
        const p = (await resolveBarangay(b.code))!;
        const text = formatShippingAddress("x".repeat(300), p);
        if (text.length > longest.length) longest = text;
      }
    }
    expect(region.size).toBe(18);
    expect(longest.length).toBeLessThanOrEqual(500);
    const parsed = shippingSchema.safeParse({ name: "Juan Dela Cruz", phone: "0917 123 4567", address: longest });
    expect(parsed.success).toBe(true);
  });
});
