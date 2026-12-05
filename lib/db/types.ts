// Shared shapes for jsonb columns (pure module, no server-only).

/** One row of an admin assistant proposal (`admin_assistant_actions.rows`). */
export type ProposalRow = {
  rowId: string;
  entity: "category" | "product" | "order";
  /** null for create rows */
  entityId: string | null;
  label: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  /** Values the row must still match at execution time (stale check). */
  expected: Record<string, unknown>;
};

/** Field-level diff of an audit entry (`admin_audit_logs.changes`). */
export type AuditChanges = Record<string, { from: unknown; to: unknown }>;

/** Per-row outcome (`admin_assistant_actions.results`). */
export type RowResult = {
  rowId: string;
  outcome: "applied" | "skipped" | "excluded" | "failed";
  message?: string;
};
