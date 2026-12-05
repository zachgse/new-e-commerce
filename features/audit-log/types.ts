// Shared audit-log types. Pure module (client + server).
import type {
  AdminAuditAction,
  AdminAuditEntityType,
  AdminAuditSource,
} from "@/lib/domain/constants";
import type { AuditChanges } from "@/lib/db/types";

/**
 * Where a write came from. Services accept it through their existing deps/options
 * parameter. Omitted = the admin form path (`source: "form"`, no proposal).
 */
export type AuditContext = { source: "assistant"; proposalId: string };

/** The acting admin (id + email snapshot). AppUser satisfies it. */
export type AuditActor = { id: string; email: string };

export type AdminAuditEntry = {
  actor: AuditActor;
  action: AdminAuditAction;
  entityType: AdminAuditEntityType;
  entityId: string;
  /** Readable snapshot: product/category name, order number, user email. */
  entityLabel: string;
  /** `{ field: { from, to } }` for changed fields only. */
  changes?: AuditChanges | null;
  metadata?: Record<string, unknown> | null;
  audit?: AuditContext;
};

/** One audit row as shown in the viewer (ISO dates). */
export type AuditLogItem = {
  id: string;
  createdAt: string;
  actorId: string;
  actorEmail: string;
  action: AdminAuditAction;
  entityType: AdminAuditEntityType;
  entityId: string;
  entityLabel: string;
  changes: AuditChanges | null;
  metadata: Record<string, unknown> | null;
  source: AdminAuditSource;
  proposalId: string | null;
};

export type AuditLogPage = {
  items: AuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

export type AuditAdminOption = { id: string; email: string };
