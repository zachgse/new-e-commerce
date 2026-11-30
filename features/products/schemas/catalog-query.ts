import { z } from "zod";

export const CATALOG_PAGE_SIZE = 12;
export const CATALOG_SORTS = ["newest", "price_asc", "price_desc", "name_asc"] as const;
export const CATALOG_AVAILABILITY = ["all", "in_stock"] as const;

export type CatalogSort = (typeof CATALOG_SORTS)[number];
export type CatalogAvailability = (typeof CATALOG_AVAILABILITY)[number];

const MAX_CENTS = 100_000_000; // 1,000,000.00

/** Takes the first value of repeated params; `undefined` for blank strings. */
const text = (max: number) =>
  z.preprocess(
    (v) => {
      const s = Array.isArray(v) ? v[0] : v;
      if (typeof s !== "string") return undefined;
      const t = s.trim();
      return t === "" ? undefined : t;
    },
    z.string().max(max).optional().catch(undefined),
  );

/** Whole-peso text such as "250" or "250.50" -> integer cents; invalid -> undefined. */
const priceToCents = z.preprocess(
  (v) => {
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s !== "string") return undefined;
    const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s.trim());
    if (!m) return undefined;
    const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
    return cents <= MAX_CENTS ? cents : undefined;
  },
  z.number().int().nonnegative().optional(),
);

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/**
 * Raw URL params -> normalized query. Never throws: any invalid value falls
 * back to its default. Pass `Object.fromEntries`-style searchParams.
 */
const schema = z.object({
  q: text(100),
  category: text(100),
  minPrice: priceToCents,
  maxPrice: priceToCents,
  availability: z.preprocess(first, z.enum(CATALOG_AVAILABILITY).catch("all")),
  sort: z.preprocess(first, z.enum(CATALOG_SORTS).catch("newest")),
  page: z.preprocess(
    (v) => {
      const s = first(v);
      return typeof s === "string" && /^\d{1,6}$/.test(s) ? Number(s) : 1;
    },
    z.number().int().min(1).catch(1),
  ),
});

export type CatalogQuery = {
  q?: string;
  category?: string;
  /** Integer cents. */
  minPriceCents?: number;
  maxPriceCents?: number;
  availability: CatalogAvailability;
  sort: CatalogSort;
  page: number;
  pageSize: number;
};

export function parseCatalogQuery(
  raw: Record<string, string | string[] | undefined>,
): CatalogQuery {
  const r = schema.parse({
    q: raw.q,
    category: raw.category,
    minPrice: raw.minPrice,
    maxPrice: raw.maxPrice,
    availability: raw.availability,
    sort: raw.sort,
    page: raw.page,
  });
  let min = r.minPrice;
  let max = r.maxPrice;
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
  return {
    q: r.q,
    category: r.category,
    minPriceCents: min,
    maxPriceCents: max,
    availability: r.availability,
    sort: r.sort,
    page: r.page,
    pageSize: CATALOG_PAGE_SIZE,
  };
}

/** Query -> URL search string (omits defaults). Price params are whole-peso text. */
export function catalogQueryToSearch(
  q: Partial<CatalogQuery>,
  overrides: { page?: number } = {},
): string {
  const p = new URLSearchParams();
  if (q.q) p.set("q", q.q);
  if (q.category) p.set("category", q.category);
  const pesos = (c: number) => (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2));
  if (q.minPriceCents !== undefined) p.set("minPrice", pesos(q.minPriceCents));
  if (q.maxPriceCents !== undefined) p.set("maxPrice", pesos(q.maxPriceCents));
  if (q.availability && q.availability !== "all") p.set("availability", q.availability);
  if (q.sort && q.sort !== "newest") p.set("sort", q.sort);
  const page = overrides.page ?? q.page;
  if (page && page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
