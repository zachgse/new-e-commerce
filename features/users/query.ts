import { z } from "zod";
import {
  USER_ROLES,
  USER_STATUSES,
  type UserRole,
  type UserStatus,
} from "@/lib/domain/constants";

export const ADMIN_USER_PAGE_SIZE = 20;

export type AdminUserQuery = {
  q?: string;
  role?: UserRole;
  status?: UserStatus;
  /** Include anonymous guest accounts (excluded by default). */
  includeGuests: boolean;
  page: number;
  pageSize: number;
};

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

const schema = z.object({
  q: z.preprocess(
    (v) => {
      const s = first(v);
      if (typeof s !== "string") return undefined;
      const t = s.trim();
      return t === "" ? undefined : t;
    },
    z.string().max(100).optional().catch(undefined),
  ),
  role: z.preprocess(first, z.enum(USER_ROLES).optional().catch(undefined)),
  status: z.preprocess(first, z.enum(USER_STATUSES).optional().catch(undefined)),
  guests: z.preprocess((v) => first(v) === "1", z.boolean()),
  page: z.preprocess(
    (v) => {
      const s = first(v);
      return typeof s === "string" && /^\d{1,6}$/.test(s) ? Number(s) : 1;
    },
    z.number().int().min(1).catch(1),
  ),
});

/** Raw URL params -> normalized query. Never throws. */
export function parseAdminUserQuery(
  raw: Record<string, string | string[] | undefined>,
): AdminUserQuery {
  const r = schema.parse({
    q: raw.q,
    role: raw.role,
    status: raw.status,
    guests: raw.guests,
    page: raw.page,
  });
  return {
    q: r.q,
    role: r.role,
    status: r.status,
    includeGuests: r.guests,
    page: r.page,
    pageSize: ADMIN_USER_PAGE_SIZE,
  };
}

export function adminUserQueryToSearch(
  q: Partial<AdminUserQuery>,
  overrides: { page?: number } = {},
): string {
  const p = new URLSearchParams();
  if (q.q) p.set("q", q.q);
  if (q.role) p.set("role", q.role);
  if (q.status) p.set("status", q.status);
  if (q.includeGuests) p.set("guests", "1");
  const page = overrides.page ?? q.page;
  if (page && page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
