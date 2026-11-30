import { adminOrderQuerySchema } from "@/features/orders/schemas";
import type { OrderStatus, PaymentStatus } from "@/lib/domain/constants";

/** Parsed, URL-safe admin order filters (never throws on bad input). */
export type OrderFilters = {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  q?: string;
  from?: string;
  to?: string;
  page: number;
};

type Raw = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined): string | undefined => {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s.trim() !== "" ? s.trim() : undefined;
};

/** Raw searchParams -> typed filters. Invalid individual values are dropped. */
export function parseOrderFilters(raw: Raw): OrderFilters {
  const out: OrderFilters = { page: 1 };
  const fields = ["status", "paymentStatus", "q", "from", "to"] as const;
  for (const key of fields) {
    const value = first(raw[key]);
    if (value === undefined) continue;
    // Validate each field on its own so one bad param doesn't drop the rest.
    const r = adminOrderQuerySchema.safeParse({ [key]: value });
    if (r.success && r.data[key] !== undefined) {
      (out as Record<string, unknown>)[key] = r.data[key];
    }
  }
  const page = first(raw.page);
  if (page && /^\d{1,5}$/.test(page)) out.page = Math.max(1, Number(page));
  return out;
}

/** Filters -> "?a=b" string ("" when empty). Page 1 is omitted. */
export function orderFiltersToSearch(
  f: Partial<OrderFilters>,
  overrides: Partial<OrderFilters> = {},
): string {
  const m = { ...f, ...overrides };
  const p = new URLSearchParams();
  if (m.status) p.set("status", m.status);
  if (m.paymentStatus) p.set("paymentStatus", m.paymentStatus);
  if (m.q) p.set("q", m.q);
  if (m.from) p.set("from", m.from);
  if (m.to) p.set("to", m.to);
  if (m.page && m.page > 1) p.set("page", String(m.page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
