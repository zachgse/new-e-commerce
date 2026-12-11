"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { Areas, Barangay, ResolvedBarangay } from "@/features/locations/types";

/** Cascading PSGC selection. `place` holds the names of the chosen barangay for the review step. */
export type AddressSelection = {
  regionCode: string;
  provinceCode: string;
  cityCode: string;
  barangayCode: string;
  place: ResolvedBarangay | null;
};

export type AddressErrors = Partial<
  Record<"regionCode" | "provinceCode" | "cityCode" | "barangayCode", string>
>;

export const EMPTY_SELECTION: AddressSelection = {
  regionCode: "",
  provinceCode: "",
  cityCode: "",
  barangayCode: "",
  place: null,
};

// Fetched data survives leaving and re-entering step 2 (the component unmounts), so going
// back and forth keeps the options without a loading flash.
let areasCache: Areas | null = null;
const barangayCache = new Map<string, Barangay[]>();
// Requests in flight are shared, so a remounted component picks up a fetch it did not start.
const pending = new Map<string, Promise<unknown>>();

function load<T>(key: string, url: string, store: (data: T) => void): Promise<T> {
  let p = pending.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        const data = (await res.json()) as T;
        store(data);
        return data;
      })
      .finally(() => pending.delete(key));
    pending.set(key, p);
  }
  return p;
}

const loadAreas = () =>
  load<Areas>("areas", "/api/locations", (a) => {
    areasCache = a;
  });
const loadBarangays = (city: string) =>
  load<{ barangays: Barangay[] }>(
    city,
    `/api/locations/barangays?city=${city}`,
    ({ barangays }) => barangayCache.set(city, barangays),
  ).then((r) => r.barangays);

const LOADING_AREAS = "Loading regions...";

/**
 * Region -> province / independent city -> city / municipality -> barangay selects. Renders
 * as grid children (the parent grid is 2 columns from sm up). Changing a level clears every
 * level below it; lower selects stay disabled until the parent is chosen.
 */
export function AddressFields({
  value,
  errors,
  disabled,
  onChange,
}: {
  value: AddressSelection;
  errors: AddressErrors;
  disabled?: boolean;
  onChange: (patch: Partial<AddressSelection>) => void;
}) {
  const [areas, setAreas] = useState<Areas | null>(areasCache);
  const [areasFailed, setAreasFailed] = useState(false);
  const [lists, setLists] = useState<Record<string, Barangay[]>>(() =>
    Object.fromEntries(barangayCache),
  );
  const [failed, setFailed] = useState<Record<string, true>>({});

  useEffect(() => {
    if (areas || areasFailed) return;
    loadAreas()
      .then(setAreas)
      .catch(() => setAreasFailed(true));
  }, [areas, areasFailed]);

  // Each response lands under its own city code, so a slow earlier request can never
  // replace the list of the city that is selected now.
  const { cityCode } = value;
  useEffect(() => {
    if (!cityCode || lists[cityCode] || failed[cityCode]) return;
    loadBarangays(cityCode)
      .then((list) => setLists((prev) => ({ ...prev, [cityCode]: list })))
      .catch(() => setFailed((prev) => ({ ...prev, [cityCode]: true })));
  }, [cityCode, lists, failed]);

  const provinces = useMemo(
    () => (areas ? areas.provinces.filter((p) => p.regionCode === value.regionCode) : []),
    [areas, value.regionCode],
  );
  const cities = useMemo(
    () => (areas ? areas.cities.filter((c) => c.provinceCode === value.provinceCode) : []),
    [areas, value.provinceCode],
  );
  const barangays = cityCode ? lists[cityCode] : undefined;
  const barangaysFailed = Boolean(cityCode && failed[cityCode] && !barangays);
  const barangaysLoading = Boolean(cityCode && !barangays && !barangaysFailed);

  function chooseRegion(regionCode: string) {
    onChange({ ...EMPTY_SELECTION, regionCode });
  }

  function chooseProvince(provinceCode: string) {
    // A province-level entry with exactly one city (e.g. City of Makati) selects it.
    const only = areas?.cities.filter((c) => c.provinceCode === provinceCode) ?? [];
    onChange({
      provinceCode,
      cityCode: only.length === 1 ? only[0].code : "",
      barangayCode: "",
      place: null,
    });
  }

  function chooseCity(code: string) {
    onChange({ cityCode: code, barangayCode: "", place: null });
  }

  function chooseBarangay(code: string) {
    const barangay = barangays?.find((b) => b.code === code);
    const region = areas?.regions.find((r) => r.code === value.regionCode);
    const province = provinces.find((p) => p.code === value.provinceCode);
    const city = cities.find((c) => c.code === value.cityCode);
    onChange({
      barangayCode: code,
      place:
        barangay && region && province && city
          ? {
              region: region.name,
              province: province.name,
              city: city.name,
              barangay: barangay.name,
              independentCity: province.independentCity,
            }
          : null,
    });
  }

  const realProvinces = provinces.filter((p) => !p.independentCity);
  const independentCities = provinces.filter((p) => p.independentCity);
  const areasLoading = !areas && !areasFailed;

  return (
    <>
      {areasFailed ? (
        <RetryNotice
          message="We could not load the list of regions."
          onRetry={() => setAreasFailed(false)}
        />
      ) : null}

      <Select
        name="regionCode"
        label="Region"
        autoComplete="off"
        required
        disabled={disabled || !areas}
        hint={areasLoading ? LOADING_AREAS : undefined}
        value={value.regionCode}
        error={errors.regionCode}
        onChange={(e) => chooseRegion(e.target.value)}
      >
        <option value="">Select region</option>
        {areas?.regions.map((r) => (
          <option key={r.code} value={r.code}>
            {r.name}
          </option>
        ))}
      </Select>

      <Select
        name="provinceCode"
        label="Province / independent city"
        autoComplete="off"
        required
        disabled={disabled || !value.regionCode || !areas}
        value={value.provinceCode}
        error={errors.provinceCode}
        onChange={(e) => chooseProvince(e.target.value)}
      >
        <option value="">Select province / independent city</option>
        {realProvinces.length > 0 ? (
          <optgroup label="Provinces">
            {realProvinces.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {independentCities.length > 0 ? (
          <optgroup label="Independent cities">
            {independentCities.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </Select>

      <Select
        name="cityCode"
        label="City / municipality"
        autoComplete="off"
        required
        disabled={disabled || !value.provinceCode || !areas}
        value={value.cityCode}
        error={errors.cityCode}
        onChange={(e) => chooseCity(e.target.value)}
      >
        <option value="">Select city / municipality</option>
        {cities.map((c) => (
          <option key={c.code} value={c.code}>
            {c.name}
          </option>
        ))}
      </Select>

      <Select
        name="barangayCode"
        label="Barangay"
        autoComplete="off"
        required
        disabled={disabled || !cityCode || barangaysLoading || barangaysFailed}
        hint={barangaysLoading ? "Loading barangays..." : undefined}
        value={value.barangayCode}
        error={errors.barangayCode}
        onChange={(e) => chooseBarangay(e.target.value)}
      >
        <option value="">{barangaysLoading ? "Loading barangays..." : "Select barangay"}</option>
        {barangays?.map((b) => (
          <option key={b.code} value={b.code}>
            {b.name}
          </option>
        ))}
      </Select>

      {barangaysFailed ? (
        <RetryNotice
          message="We could not load the barangays."
          onRetry={() =>
            setFailed((prev) => {
              const next = { ...prev };
              delete next[cityCode];
              return next;
            })
          }
        />
      ) : null}
    </>
  );
}

function RetryNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger px-3 py-2 text-sm text-danger sm:col-span-2"
    >
      <span>{message}</span>
      <Button
        size="sm"
        variant="outline"
        icon={<RefreshCw aria-hidden className="size-3.5" />}
        onClick={onRetry}
      >
        Retry
      </Button>
    </div>
  );
}
