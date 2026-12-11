// Shared (client + server) types for the PSGC address data (D19).

export type Region = { code: string; name: string };

/** A province, or an independent city / Special Geographic Area (province-level in PSGC). */
export type Province = {
  code: string;
  regionCode: string;
  name: string;
  /** Independent city (HUC or similar): listed under "Independent cities". */
  independentCity: boolean;
};

/** City or municipality; `code` is the 7-digit region + city code. */
export type City = { code: string; provinceCode: string; name: string };

export type Barangay = {
  /** Full 10-digit PSGC code. */
  code: string;
  name: string;
};

export type Areas = {
  release: string;
  regions: Region[];
  provinces: Province[];
  cities: City[];
};

/** Names of a barangay and its parents, resolved on the server from the code. */
export type ResolvedBarangay = {
  region: string;
  province: string;
  city: string;
  barangay: string;
  independentCity: boolean;
};

export const CITY_CODE_RE = /^\d{7}$/;
export const BARANGAY_CODE_RE = /^\d{10}$/;
