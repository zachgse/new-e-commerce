import "server-only";

// PSGC lookups from the bundled PSA data (D19). No network access at runtime. The area file
// is small and loaded eagerly; the barangay file (~860 KB) is loaded on first use.
import areasFile from "./data/areas.json";
import type { Areas, Barangay, City, Province, ResolvedBarangay } from "./types";
import { BARANGAY_CODE_RE, CITY_CODE_RE } from "./types";

type AreasFile = {
  release: string;
  regions: [string, string][];
  provinces: [string, string, string, 0 | 1][];
  cities: [string, string, string][];
};
type BarangaysFile = Record<string, [string, string][]>;

type Index = {
  areas: Areas;
  regionByCode: Map<string, string>;
  provinceByCode: Map<string, Province>;
  cityByCode: Map<string, City>;
};

let index: Index | undefined;
function getIndex(): Index {
  if (index) return index;
  const f = areasFile as unknown as AreasFile;
  const areas: Areas = {
    release: f.release,
    regions: f.regions.map(([code, name]) => ({ code, name })),
    provinces: f.provinces.map(([code, regionCode, name, ind]) => ({
      code,
      regionCode,
      name,
      independentCity: ind === 1,
    })),
    cities: f.cities.map(([code, provinceCode, name]) => ({ code, provinceCode, name })),
  };
  index = {
    areas,
    regionByCode: new Map(areas.regions.map((r) => [r.code, r.name])),
    provinceByCode: new Map(areas.provinces.map((p) => [p.code, p])),
    cityByCode: new Map(areas.cities.map((c) => [c.code, c])),
  };
  return index;
}

let barangays: Promise<BarangaysFile> | undefined;
function loadBarangays(): Promise<BarangaysFile> {
  barangays ??= import("./data/barangays.json").then((m) => m.default as unknown as BarangaysFile);
  return barangays;
}

/** Regions, provinces / independent cities and cities, sorted by name (regions by code). */
export function getAreas(): Areas {
  return getIndex().areas;
}

/** Barangays of a 7-digit city code, sorted by name; null when the city is unknown. */
export async function getBarangays(cityCode: string): Promise<Barangay[] | null> {
  if (!CITY_CODE_RE.test(cityCode) || !getIndex().cityByCode.has(cityCode)) return null;
  const list = (await loadBarangays())[cityCode];
  if (!list) return null;
  return list.map(([suffix, name]) => ({ code: cityCode + suffix, name }));
}

/**
 * Resolve a 10-digit barangay code to the names of its barangay, city, province and region,
 * or null when it does not exist. The server never trusts names sent by the client.
 */
export async function resolveBarangay(code: string): Promise<ResolvedBarangay | null> {
  if (!BARANGAY_CODE_RE.test(code)) return null;
  const { cityByCode, provinceByCode, regionByCode } = getIndex();
  const city = cityByCode.get(code.slice(0, 7));
  if (!city) return null;
  const barangay = (await loadBarangays())[city.code]?.find(([suffix]) => suffix === code.slice(7));
  const province = provinceByCode.get(city.provinceCode);
  const region = province ? regionByCode.get(province.regionCode) : undefined;
  if (!barangay || !province || !region) return null;
  return {
    region,
    province: province.name,
    city: city.name,
    barangay: barangay[1],
    independentCity: province.independentCity,
  };
}
