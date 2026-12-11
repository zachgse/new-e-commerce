// PSGC data and lookups (D19, ORD-08).
import { describe, expect, it } from "vitest";
import { getAreas, getBarangays, resolveBarangay } from "@/features/locations/service";

describe("PSGC areas data (D19)", () => {
  const areas = getAreas();

  it("has the expected counts of regions and cities", () => {
    expect(areas.regions).toHaveLength(18);
    expect(areas.cities).toHaveLength(1655);
  });

  it("has 42011 barangays in total, none in an unknown city", async () => {
    let total = 0;
    for (const c of areas.cities) total += (await getBarangays(c.code))?.length ?? 0;
    expect(total).toBe(42011);
  });

  it("every province has an existing region and at least one city", () => {
    const regions = new Set(areas.regions.map((r) => r.code));
    const withCities = new Set(areas.cities.map((c) => c.provinceCode));
    expect(areas.provinces.length).toBeGreaterThan(0);
    for (const p of areas.provinces) {
      expect(regions.has(p.regionCode), `region of ${p.name}`).toBe(true);
      expect(withCities.has(p.code), `cities of ${p.name}`).toBe(true);
    }
  });

  it("every city belongs to an existing province and has at least one barangay", async () => {
    const provinces = new Set(areas.provinces.map((p) => p.code));
    for (const c of areas.cities) {
      expect(provinces.has(c.provinceCode), `province of ${c.name}`).toBe(true);
      const list = await getBarangays(c.code);
      expect(list?.length ?? 0, `barangays of ${c.name} (${c.code})`).toBeGreaterThan(0);
    }
  });

  it("codes are unique at every level, including the full 10-digit barangay codes", async () => {
    const unique = (codes: string[]) => expect(new Set(codes).size).toBe(codes.length);
    unique(areas.regions.map((r) => r.code));
    unique(areas.provinces.map((p) => p.code));
    unique(areas.cities.map((c) => c.code));
    const all: string[] = [];
    for (const c of areas.cities) for (const b of (await getBarangays(c.code)) ?? []) all.push(b.code);
    unique(all);
    for (const code of all) expect(code).toMatch(/^\d{10}$/);
  });

  it("has no empty, untrimmed or whitespace-doubled names", async () => {
    const bad = (name: string) => name === "" || name !== name.trim() || /\s{2,}/.test(name);
    const names = [
      ...areas.regions.map((r) => r.name),
      ...areas.provinces.map((p) => p.name),
      ...areas.cities.map((c) => c.name),
    ];
    for (const c of areas.cities) for (const b of (await getBarangays(c.code)) ?? []) names.push(b.name);
    expect(names.filter(bad)).toEqual([]);
  });

  it("every barangay resolves from its code, and its city code is a prefix", async () => {
    const city = areas.cities.find((c) => c.name === "Quezon" && c.provinceCode === "04056")!;
    const list = (await getBarangays(city.code))!;
    for (const b of list) {
      expect(b.code.startsWith(city.code)).toBe(true);
      expect(await resolveBarangay(b.code)).toMatchObject({ barangay: b.name, city: "Quezon", province: "Quezon" });
    }
  });
});

describe("getBarangays (D19)", () => {
  it("returns null for an unknown or malformed city code", async () => {
    for (const code of ["9999999", "", "123", "13806011", "abcdefg", "1380601 ", "../etc/x"]) {
      expect(await getBarangays(code), JSON.stringify(code)).toBeNull();
    }
  });

  it("returns full 10-digit codes for a known city", async () => {
    const list = (await getBarangays("1380601"))!;
    expect(list[0]).toEqual({ code: "1380601001", name: "Barangay 1" });
  });
});

describe("resolveBarangay (D19)", () => {
  it("resolves a Manila district barangay with all parents", async () => {
    expect(await resolveBarangay("1380601001")).toEqual({
      region: "National Capital Region (NCR)",
      province: "City of Manila",
      city: "Tondo I/II",
      barangay: "Barangay 1",
      independentCity: true,
    });
  });

  it("resolves a normal province barangay (not an independent city)", async () => {
    expect(await resolveBarangay("0405637001")).toEqual({
      region: "Region IV-A (CALABARZON)",
      province: "Quezon",
      city: "Quezon",
      barangay: "Apad",
      independentCity: false,
    });
  });

  it("returns null for unknown, nonexistent-suffix and malformed codes", async () => {
    const codes = [
      "9999999999",
      "1380601999",
      "0000000000",
      "",
      "1380601",
      "138060100",
      "13806010011",
      "13806010a1",
      " 1380601001",
      "1380601001 ",
      "1380601001\n",
      "1380-601-001",
    ];
    for (const c of codes) expect(await resolveBarangay(c), JSON.stringify(c)).toBeNull();
  });
});
