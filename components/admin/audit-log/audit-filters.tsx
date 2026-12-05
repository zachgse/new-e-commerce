import Link from "next/link";
import { RotateCcw, Search } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { AUDIT_ACTION_LABEL, AUDIT_ENTITY_LABEL } from "@/features/audit-log/labels";
import { hasAuditFilters, type AuditLogQuery } from "@/features/audit-log/query";
import type { AuditAdminOption } from "@/features/audit-log/types";
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_ENTITY_TYPES } from "@/lib/domain/constants";

/** Plain GET form so filters live in the URL (any change resets to page 1). */
export function AuditLogFilters({ query, admins }: { query: AuditLogQuery; admins: AuditAdminOption[] }) {
  return (
    <form
      method="get"
      action="/admin/audit-log"
      role="search"
      aria-label="Filter audit log"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
    >
      <Select name="admin" label="Admin" defaultValue={query.adminId ?? ""}>
        <option value="">All admins</option>
        {admins.map((a) => (
          <option key={a.id} value={a.id}>
            {a.email}
          </option>
        ))}
      </Select>
      <Select name="entityType" label="Entity" defaultValue={query.entityType ?? ""}>
        <option value="">All entities</option>
        {ADMIN_AUDIT_ENTITY_TYPES.map((t) => (
          <option key={t} value={t}>
            {AUDIT_ENTITY_LABEL[t]}
          </option>
        ))}
      </Select>
      <Select name="action" label="Action" defaultValue={query.action ?? ""}>
        <option value="">All actions</option>
        {ADMIN_AUDIT_ACTIONS.map((a) => (
          <option key={a} value={a}>
            {AUDIT_ACTION_LABEL[a]}
          </option>
        ))}
      </Select>
      <Input name="from" type="date" label="From (Manila)" defaultValue={query.from ?? ""} />
      <Input name="to" type="date" label="To (Manila)" defaultValue={query.to ?? ""} />
      <div className="flex gap-2 sm:col-span-2 lg:col-span-5">
        <Button type="submit" icon={<Search aria-hidden className="size-4" />}>
          Apply
        </Button>
        {hasAuditFilters(query) ? (
          <Link href="/admin/audit-log" className={buttonClasses({ variant: "outline" })}>
            <RotateCcw aria-hidden className="size-4" />
            Clear
          </Link>
        ) : null}
      </div>
    </form>
  );
}
