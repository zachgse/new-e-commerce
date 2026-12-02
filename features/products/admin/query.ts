import { z } from "zod";
import { PRODUCT_STATUSES, type ProductStatus } from "@/lib/domain/constants";
import { UUID_RE } from "@/lib/utils/uuid";

export const ADMIN_PRODUCT_PAGE_SIZE = 15;
export const ADMIN_PRODUCT_SORTS = [
  "updated",
  "newest",
  "name_asc",
  "price_asc",
  "price_desc",
  "stock_asc",
] as const;
export type AdminProductSort = (typeof ADMIN_PRODUCT_SORTS)[number];

export const ADMIN_SORT_LABELS: Record<AdminProductSort, string> = {
  updated: "Recently updated",
  newest: "Newest",
  name_asc: "Name (A-Z)",
  price_asc: "Price (low to high)",
  price_desc: "Price (high to low)",
  stock_asc: "Stock (low to high)",
};

export type AdminProductQuery = {
  q?: string;
  /** Category id (uuid); anything else is dropped. */
  category?: string;
  status?: ProductStatus;
  sort: AdminProductSort;
  page: number;
  pageSize: number;
};

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const text = (max: number) =>
  z.preprocess(
    (v) => {
      const s = first(v);
      if (typeof s !== "string") return undefined;
      const t = s.trim();
      return t === "" ? undefined : t;
    },
    z.string().max(max).optional().catch(undefined),
  );

const schema = z.object({
  q: text(100),
  category: z.preprocess((v) => {
    const s = first(v);
    return typeof s === "string" && UUID_RE.test(s.trim()) ? s.trim() : undefined;
  }, z.string().optional()),
  status: z.preprocess(first, z.enum(PRODUCT_STATUSES).optional().catch(undefined)),
  sort: z.preprocess(first, z.enum(ADMIN_PRODUCT_SORTS).catch("updated")),
  page: z.preprocess(
    (v) => {
      const s = first(v);
      return typeof s === "string" && /^\d{1,6}$/.test(s) ? Number(s) : 1;
    },
    z.number().int().min(1).catch(1),
  ),
});

/** Raw URL params -> normalized query. Never throws. */
export function parseAdminProductQuery(
  raw: Record<string, string | string[] | undefined>,
): AdminProductQuery {
  const r = schema.parse({
    q: raw.q,
    category: raw.category,
    status: raw.status,
    sort: raw.sort,
    page: raw.page,
  });
  return { ...r, pageSize: ADMIN_PRODUCT_PAGE_SIZE };
}

export function adminProductQueryToSearch(
  q: Partial<AdminProductQuery>,
  overrides: { page?: number } = {},
): string {
  const p = new URLSearchParams();
  if (q.q) p.set("q", q.q);
  if (q.category) p.set("category", q.category);
  if (q.status) p.set("status", q.status);
  if (q.sort && q.sort !== "updated") p.set("sort", q.sort);
  const page = overrides.page ?? q.page;
  if (page && page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
