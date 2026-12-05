import "server-only";
import type { AppUser } from "@/lib/auth/session";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { db as defaultDb, type Database } from "@/lib/db/client";
import type { AuditChanges } from "@/lib/db/types";
import type {
  AdminAuditAction,
  AdminAuditEntityType,
  AdminAuditSource,
} from "@/lib/domain/constants";
import { truncateAuditText } from "./diff";
import type { AuditLogQuery } from "./query";
import * as repo from "./repository";
import type { AdminAuditEntry, AuditAdminOption, AuditLogItem, AuditLogPage } from "./types";

// Admin audit log (D15, AUDIT-01..06). Recording is called by the other admin
// services inside the transaction of the write they record; reading re-asserts
// the admin actor like every admin service.

export type AuditDeps = { db?: Database };

/** Keys that must never reach an entry (AUDIT-05), whatever the caller passes. */
const FORBIDDEN_KEY = /password|passwd|token|secret|phone|address/i;
const LABEL_MAX = 255;

function clean<T extends Record<string, unknown>>(
  obj: T | null | undefined,
  mapValue: (key: string, value: unknown) => unknown,
): Record<string, unknown> | null {
  if (!obj) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_KEY.test(key)) continue;
    out[key] = mapValue(key, value);
  }
  return Object.keys(out).length ? out : null;
}

const truncateValue = (value: unknown) => (typeof value === "string" ? truncateAuditText(value) : value);

/**
 * Insert one audit entry. `tx` MUST be the transaction of the change being
 * recorded (AUDIT-02): if this insert fails, the change rolls back with it.
 * The caller has already run assertAdminActor and decided the write was not a
 * no-op (AUDIT-01); this function never decides that.
 */
export async function recordAdminAudit(tx: Database, entry: AdminAuditEntry): Promise<void> {
  const source: AdminAuditSource = entry.audit?.source === "assistant" ? "assistant" : "form";
  const proposalId = source === "assistant" ? (entry.audit?.proposalId ?? null) : null;
  if (source === "assistant" && !proposalId) throw new Error("Assistant audit entries need a proposalId.");

  const changes = clean(entry.changes as Record<string, unknown> | null | undefined, (_k, v) => {
    const c = v as { from: unknown; to: unknown };
    return { from: truncateValue(c.from), to: truncateValue(c.to) };
  }) as AuditChanges | null;
  const metadata = clean(entry.metadata, (_k, v) => truncateValue(v));

  await repo.insertAuditEntry(tx, {
    actorId: entry.actor.id,
    actorEmail: entry.actor.email,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    entityLabel: entry.entityLabel.slice(0, LABEL_MAX),
    changes,
    metadata,
    source,
    proposalId,
  });
}

function toItem(row: repo.AuditLogRow): AuditLogItem {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    actorId: row.actorId,
    actorEmail: row.actorEmail,
    action: row.action as AdminAuditAction,
    entityType: row.entityType as AdminAuditEntityType,
    entityId: row.entityId,
    entityLabel: row.entityLabel,
    changes: row.changes ?? null,
    metadata: row.metadata ?? null,
    source: row.source as AdminAuditSource,
    proposalId: row.proposalId,
  };
}

export async function listAdminAuditLogs(
  actor: AppUser,
  query: AuditLogQuery,
  deps: AuditDeps = {},
): Promise<AuditLogPage> {
  assertAdminActor(actor);
  const { items, total } = await repo.listEntries(deps.db ?? defaultDb, query);
  return {
    items: items.map(toItem),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

/** Admins who have at least one entry (for the filter dropdown). */
export async function listAuditAdminOptions(
  actor: AppUser,
  deps: AuditDeps = {},
): Promise<AuditAdminOption[]> {
  assertAdminActor(actor);
  return repo.listActors(deps.db ?? defaultDb);
}
