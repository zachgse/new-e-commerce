import type { AuditChanges } from "@/lib/db/types";

// Pure helpers that build the `changes` object of an audit entry (AUDIT-03/05).

export const AUDIT_TEXT_MAX = 500;

/** Long text values are truncated (AUDIT-05). */
export function truncateAuditText(value: string, max: number = AUDIT_TEXT_MAX): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function normalize(value: unknown): unknown {
  if (value === undefined) return null;
  return typeof value === "string" ? truncateAuditText(value) : value;
}

/**
 * `{ field: [from, to] }` -> `{ field: { from, to } }` for fields that actually
 * changed. Comparison is on the untruncated values, so an edit past the cut-off
 * of a long description is still recorded. Create entries pass `from: null`.
 */
export function diffChanges(pairs: Record<string, readonly [from: unknown, to: unknown]>): AuditChanges {
  const out: AuditChanges = {};
  for (const [field, [from, to]] of Object.entries(pairs)) {
    const a = from === undefined ? null : from;
    const b = to === undefined ? null : to;
    if (a === b) continue;
    out[field] = { from: normalize(a), to: normalize(b) };
  }
  return out;
}

export const isEmptyChanges = (c: AuditChanges | null | undefined): boolean => !c || Object.keys(c).length === 0;
