import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatManilaDateTime } from "@/features/admin-assistant/dates";
import {
  AUDIT_ACTION_LABEL,
  AUDIT_ENTITY_LABEL,
  auditChangeLines,
  auditEntityHref,
  auditMetadataLines,
} from "@/features/audit-log/labels";
import type { AuditLogItem } from "@/features/audit-log/types";

function Changes({ item }: { item: AuditLogItem }) {
  const lines = auditChangeLines(item);
  const meta = auditMetadataLines(item);
  if (lines.length === 0 && meta.length === 0) return <span className="text-ink-muted">-</span>;
  return (
    <div className="flex flex-col gap-1">
      {lines.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {lines.map((l) => (
            <li key={l.label} className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="font-medium">{l.label}:</span>
              <span className="text-ink-muted break-words">{l.from}</span>
              <ArrowRight aria-label="changed to" className="size-3.5 shrink-0 translate-y-0.5 text-ink-muted" />
              <span className="break-words">{l.to}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {meta.length > 0 ? <p className="text-xs text-ink-muted">{meta.join(" · ")}</p> : null}
    </div>
  );
}

export function AuditLogTable({ items }: { items: AuditLogItem[] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-240 border-collapse text-left text-sm">
        <caption className="sr-only">Admin audit log, newest first</caption>
        <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
          <tr>
            <th scope="col" className="px-3 py-2.5 font-medium">Time (Manila)</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Admin</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Action</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Entity</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Source</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Changes</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {items.map((item) => {
            const href = auditEntityHref(item.entityType, item.entityId);
            const label = item.entityLabel || AUDIT_ENTITY_LABEL[item.entityType];
            return (
              <tr key={item.id} className="align-top">
                <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                  <time dateTime={item.createdAt}>{formatManilaDateTime(item.createdAt)}</time>
                </td>
                <td className="max-w-56 px-3 py-2.5 break-all">{item.actorEmail}</td>
                <td className="px-3 py-2.5 whitespace-nowrap">{AUDIT_ACTION_LABEL[item.action]}</td>
                <td className="max-w-64 px-3 py-2.5">
                  <span className="block text-xs text-ink-muted">{AUDIT_ENTITY_LABEL[item.entityType]}</span>
                  {href ? (
                    <Link href={href} className="font-medium break-words hover:text-brand hover:underline">
                      {label}
                    </Link>
                  ) : (
                    <span className="font-medium break-words">{label}</span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  <Badge tone={item.source === "assistant" ? "info" : "neutral"}>
                    {item.source === "assistant" ? "Assistant" : "Form"}
                  </Badge>
                </td>
                <td className="min-w-64 px-3 py-2.5">
                  <Changes item={item} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
