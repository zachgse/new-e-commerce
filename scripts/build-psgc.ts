// Builds the bundled PSGC (Philippine Standard Geographic Code) data used by the
// checkout address dropdowns (D19).
//
// Source:  @jobuntux/psgc 0.2.1 (MIT), PSA release 2025-2Q. Treated as data only: download
//          the npm tarball, extract it somewhere, and pass its data directory here.
// Rerun:   npx tsx scripts/build-psgc.ts <dir>/package/data/<release> [release-label]
//          e.g. npx tsx scripts/build-psgc.ts ./tmp/package/data/2025-2Q 2025-2Q
// Output:  features/locations/data/areas.json      regions, provinces, cities
//          features/locations/data/barangays.json  barangays keyed by 7-digit city code
//
// Output shapes (tuples keep the files small; features/locations/service.ts expands them):
//   areas.json     { release, regions: [code, name][],
//                    provinces: [code, regionCode, name, independent 0|1][],
//                    cities: [code, provinceCode, name][] }
//   barangays.json { "<7-digit city code>": [<3-digit suffix>, name][] }
// A barangay's full 10-digit PSGC code is the city code followed by its suffix.
//
// Source quirks handled here:
//   - names carry trailing spaces: trimmed
//   - independent cities (cityClass "HUC") are province-level rows: flagged, kept as such
//   - City of Isabela, Pateros and the 8 BARMM "Special Geographic Area" municipalities have
//     no province row: province-level entries are synthesized
//   - the "City of Manila" muncity has a malformed code and no barangays: dropped (Manila's
//     14 districts stay as its city-level options)
//   - city code = regCode + munCityCode (7 digits); the source psgcCode is unreliable for HUCs
import fs from "node:fs";
import path from "node:path";

type SrcRegion = { regCode: string; regionName: string };
type SrcProvince = { regCode: string; provCode: string; provName: string; cityClass: string | null };
type SrcCity = { regCode: string; provCode: string; munCityCode: string; munCityName: string };
type SrcBarangay = {
  psgcCode: string;
  regCode: string;
  munCityCode: string;
  brgyCode: string;
  brgyName: string;
};

function fail(message: string): never {
  throw new Error(`build-psgc: ${message}`);
}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) fail(message);
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const byName = <T,>(name: (x: T) => string) => (a: T, b: T) =>
  name(a).localeCompare(name(b), "en", { numeric: true, sensitivity: "base" }) ||
  (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0);

function readJson<T>(dir: string, file: string): T {
  return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as T;
}

// Synthesized province-level entries for muncities that have no province row.
const SYNTHETIC: Record<string, { name: string; independent: boolean }> = {
  "09901": { name: "City of Isabela", independent: true },
  "13817": { name: "Pateros", independent: true },
  "19999": { name: "Special Geographic Area", independent: false },
};

function main() {
  const dir = process.argv[2];
  const release = process.argv[3] ?? path.basename(dir ?? "");
  if (!dir) fail("usage: tsx scripts/build-psgc.ts <source data dir> [release label]");

  const srcRegions = readJson<SrcRegion[]>(dir, "regions.json");
  const srcProvinces = readJson<SrcProvince[]>(dir, "provinces.json");
  const srcCities = readJson<SrcCity[]>(dir, "muncities.json");
  const srcBarangays = readJson<SrcBarangay[]>(dir, "barangays.json");

  // Regions, in code order (NCR 13, CAR 14, then the rest numerically).
  const regions = srcRegions
    .map((r) => ({ code: r.regCode, name: clean(r.regionName) }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const regionCodes = new Set(regions.map((r) => r.code));
  assert(regions.length === 18 && regionCodes.size === 18, "expected 18 unique regions");

  // Provinces and independent cities.
  const provinces = new Map<string, { code: string; regionCode: string; name: string; independent: boolean }>();
  for (const p of srcProvinces) {
    assert(p.cityClass === null || p.cityClass === "HUC", `unknown cityClass ${p.cityClass} for ${p.provName}`);
    const code = p.regCode + p.provCode;
    assert(!provinces.has(code), `duplicate province code ${code}`);
    provinces.set(code, {
      code,
      regionCode: p.regCode,
      name: clean(p.provName),
      independent: p.cityClass === "HUC",
    });
  }
  const hucs = [...provinces.values()].filter((p) => p.independent);
  assert(hucs.length === 33, `expected 33 independent cities, got ${hucs.length}`);
  for (const must of ["Pasay City", "Quezon City", "City of Makati", "City of Cebu", "City of Manila"]) {
    assert(hucs.some((p) => p.name === must), `${must} must be flagged as an independent city`);
  }
  for (const p of provinces.values()) {
    if (!p.independent) {
      assert(
        !/^city of /i.test(p.name) && !/ city$/i.test(p.name),
        `${p.name} looks like a city but is not flagged`,
      );
    }
  }

  // Cities / municipalities. Synthesize missing province rows.
  const cities: { code: string; provinceCode: string; name: string }[] = [];
  const cityCodes = new Set<string>();
  for (const c of srcCities) {
    const name = clean(c.munCityName);
    const provinceCode = c.regCode + c.provCode;
    if (name === "City of Manila" && c.munCityCode === "80600") continue; // malformed, no barangays
    if (!provinces.has(provinceCode)) {
      const syn = SYNTHETIC[provinceCode];
      assert(syn, `muncity ${name} (${provinceCode}) has no province row and no synthetic entry`);
      provinces.set(provinceCode, {
        code: provinceCode,
        regionCode: c.regCode,
        name: syn.name,
        independent: syn.independent,
      });
    }
    const code = c.regCode + c.munCityCode;
    assert(/^\d{7}$/.test(code), `bad city code ${code} for ${name}`);
    assert(!cityCodes.has(code), `duplicate city code ${code}`);
    cityCodes.add(code);
    cities.push({ code, provinceCode, name });
  }
  assert(cities.length === srcCities.length - 1, "exactly one muncity (City of Manila) must be dropped");
  for (const code of Object.keys(SYNTHETIC)) assert(provinces.has(code), `synthetic province ${code} unused`);

  const citiesByProvince = new Map<string, number>();
  for (const c of cities) citiesByProvince.set(c.provinceCode, (citiesByProvince.get(c.provinceCode) ?? 0) + 1);
  for (const p of provinces.values()) {
    assert(regionCodes.has(p.regionCode), `province ${p.name} has unknown region ${p.regionCode}`);
    const n = citiesByProvince.get(p.code) ?? 0;
    assert(n >= 1, `province ${p.name} has no cities`);
    if (p.independent && p.name !== "City of Manila") {
      assert(n === 1, `independent city ${p.name} should hold exactly one city, has ${n}`);
      const only = cities.find((c) => c.provinceCode === p.code);
      assert(only?.name === p.name, `independent city ${p.name} holds "${only?.name}"`);
    }
  }
  const manilaCities = cities.filter((c) => c.provinceCode === "13806");
  assert(manilaCities.length === 14, `Manila should keep 14 districts, has ${manilaCities.length}`);

  // Barangays keyed by city code; the 3-digit suffix completes the 10-digit code.
  const barangays = new Map<string, [string, string][]>();
  const barangayCodes = new Set<string>();
  for (const b of srcBarangays) {
    const city = b.regCode + b.munCityCode;
    assert(cityCodes.has(city), `barangay ${b.psgcCode} belongs to unknown city ${city}`);
    assert(/^\d{10}$/.test(b.psgcCode) && b.psgcCode.startsWith(city), `bad barangay code ${b.psgcCode}`);
    assert(!barangayCodes.has(b.psgcCode), `duplicate barangay code ${b.psgcCode}`);
    barangayCodes.add(b.psgcCode);
    const name = clean(b.brgyName);
    assert(name, `barangay ${b.psgcCode} has an empty name`);
    let list = barangays.get(city);
    if (!list) barangays.set(city, (list = []));
    list.push([b.psgcCode.slice(7), name]);
  }
  assert(barangayCodes.size === srcBarangays.length, "barangay count changed");
  for (const c of cities) assert(barangays.has(c.code), `city ${c.name} (${c.code}) has no barangays`);
  const nameSeen = new Set<string>();
  for (const [city, list] of barangays) {
    list.sort(byName((x) => x[1]));
    for (const [, name] of list) {
      assert(!nameSeen.has(`${city}|${name}`), `duplicate barangay name ${name} in ${city}`);
      nameSeen.add(`${city}|${name}`);
    }
  }

  const provinceList = [...provinces.values()].sort(byName((p) => p.name));
  const cityList = cities.sort(byName((c) => c.name));
  const areas = {
    release,
    regions: regions.map((r) => [r.code, r.name]),
    provinces: provinceList.map((p) => [p.code, p.regionCode, p.name, p.independent ? 1 : 0]),
    cities: cityList.map((c) => [c.code, c.provinceCode, c.name]),
  };

  const outDir = path.join(process.cwd(), "features", "locations", "data");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "areas.json"), JSON.stringify(areas) + "\n");
  // One line per city keeps diffs reviewable while staying compact.
  const lines = [...barangays.keys()]
    .sort()
    .map((k) => `${JSON.stringify(k)}:${JSON.stringify(barangays.get(k))}`);
  fs.writeFileSync(path.join(outDir, "barangays.json"), `{\n${lines.join(",\n")}\n}\n`);

  const size = (f: string) => fs.statSync(path.join(outDir, f)).size;
  console.log(
    `regions ${regions.length}, provinces ${provinceList.filter((p) => !p.independent).length}, ` +
      `independent cities ${provinceList.filter((p) => p.independent).length}, cities ${cityList.length}, ` +
      `barangays ${barangayCodes.size} (areas.json ${size("areas.json")} B, barangays.json ${size("barangays.json")} B)`,
  );
}

main();
