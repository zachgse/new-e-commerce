import { z } from "zod";
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_ENTITY_TYPES } from "@/lib/domain/constants";
import type { AdminAuditAction, AdminAuditEntityType } from "@/lib/domain/constants";

// URL params -> typed query for /admin/audit-log (AUDIT-06). Pure module. Every
// field is validated on its own; a bad value falls back to its default.

export const AUDIT_LOG_PAGE_SIZE = 50;

export type AuditLogQuery = {
  adminId?: string;
  entityType?: AdminAuditEntityType;
  action?: AdminAuditAction;
  /** Inclusive start day, YYYY-MM-DD (Asia/Manila). */
  from?: string;
  /** Inclusive end day, YYYY-MM-DD (Asia/Manila). */
  to?: string;
  page: number;
  pageSize: number;
};

type Raw = Record<string, string | string[] | undefined>;

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

const schema = z.object({
  admin: z.preprocess(first, z.uuid().optional().catch(undefined)),
  entityType: z.preprocess(first, z.enum(ADMIN_AUDIT_ENTITY_TYPES).optional().catch(undefined)),
  action: z.preprocess(first, z.enum(ADMIN_AUDIT_ACTIONS).optional().catch(undefined)),
  from: z.preprocess(first, z.iso.date().optional().catch(undefined)),
  to: z.preprocess(first, z.iso.date().optional().catch(undefined)),
  page: z.preprocess(
    (v) => {
      const s = first(v);
      return typeof s === "string" && /^\d{1,5}$/.test(s) ? Number(s) : 1;
    },
    z.number().int().min(1).catch(1),
  ),
});

/** Raw searchParams -> normalized query. Never throws. */
export function parseAuditLogQuery(raw: Raw): AuditLogQuery {
  const r = schema.parse({
    admin: raw.admin,
    entityType: raw.entityType,
    action: raw.action,
    from: raw.from,
    to: raw.to,
    page: raw.page,
  });
  return {
    adminId: r.admin,
    entityType: r.entityType,
    action: r.action,
    from: r.from,
    to: r.to,
    page: r.page,
    pageSize: AUDIT_LOG_PAGE_SIZE,
  };
}

export function hasAuditFilters(q: AuditLogQuery): boolean {
  return Boolean(q.adminId || q.entityType || q.action || q.from || q.to);
}

/** Query -> "?a=b" ("" when empty). Page 1 is omitted. */
export function auditLogQueryToSearch(q: Partial<AuditLogQuery>, overrides: { page?: number } = {}): string {
  const p = new URLSearchParams();
  if (q.adminId) p.set("admin", q.adminId);
  if (q.entityType) p.set("entityType", q.entityType);
  if (q.action) p.set("action", q.action);
  if (q.from) p.set("from", q.from);
  if (q.to) p.set("to", q.to);
  const page = overrides.page ?? q.page;
  if (page && page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `?${s}` : "";
}
