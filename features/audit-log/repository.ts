import "server-only";
import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { adminAuditLogs, type AdminAuditLog, type NewAdminAuditLog } from "@/lib/db/schema";
import { STORE_TIME_ZONE } from "@/lib/domain/constants";
import type { AuditLogQuery } from "./query";

// Append-only (AUDIT-04): this module exposes insert and read queries only.
// There is deliberately no update or delete function for admin_audit_logs.

export type AuditLogRow = AdminAuditLog;

/** Insert one entry. Pass the transaction of the change being recorded (AUDIT-02). */
export async function insertAuditEntry(db: Database, values: NewAdminAuditLog): Promise<void> {
  await db.insert(adminAuditLogs).values(values);
}

function filters(query: AuditLogQuery): SQL | undefined {
  const conds: SQL[] = [];
  if (query.adminId) conds.push(eq(adminAuditLogs.actorId, query.adminId));
  if (query.entityType) conds.push(eq(adminAuditLogs.entityType, query.entityType));
  if (query.action) conds.push(eq(adminAuditLogs.action, query.action));
  // Asia/Manila day boundaries, same SQL as the admin order filters.
  if (query.from) {
    conds.push(
      gte(adminAuditLogs.createdAt, sql`(${query.from}::date)::timestamp at time zone ${STORE_TIME_ZONE}::text`),
    );
  }
  if (query.to) {
    conds.push(
      lt(adminAuditLogs.createdAt, sql`((${query.to}::date + 1)::timestamp) at time zone ${STORE_TIME_ZONE}::text`),
    );
  }
  return conds.length ? and(...conds) : undefined;
}

export async function listEntries(
  db: Database,
  query: AuditLogQuery,
): Promise<{ items: AuditLogRow[]; total: number }> {
  const where = filters(query);
  const pageSize = Math.max(1, query.pageSize);
  const page = Math.max(1, query.page);
  const [items, totals] = await Promise.all([
    db
      .select()
      .from(adminAuditLogs)
      .where(where)
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(adminAuditLogs).where(where),
  ]);
  return { items, total: totals[0]?.n ?? 0 };
}

/** Admins that have at least one entry (filter dropdown), by latest known email. */
export async function listActors(db: Database): Promise<{ id: string; email: string }[]> {
  const rows = await db
    .select({
      id: adminAuditLogs.actorId,
      email: sql<string>`(array_agg(${adminAuditLogs.actorEmail} order by ${adminAuditLogs.createdAt} desc))[1]`,
    })
    .from(adminAuditLogs)
    .groupBy(adminAuditLogs.actorId);
  return rows.sort((a, b) => a.email.localeCompare(b.email));
}
