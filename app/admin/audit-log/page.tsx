import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { AuditLogFilters } from "@/components/admin/audit-log/audit-filters";
import { AuditLogTable } from "@/components/admin/audit-log/audit-table";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { auditLogQueryToSearch, hasAuditFilters, parseAuditLogQuery } from "@/features/audit-log/query";
import { listAdminAuditLogs, listAuditAdminOptions } from "@/features/audit-log/service";
import { requireAdminPage } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Audit log" };

// Per-request admin data: read inside <Suspense> after requireAdminPage(), like
// /admin/users. Nothing here is cached.
async function AuditLogResults({
  searchParams,
}: {
  searchParams: PageProps<"/admin/audit-log">["searchParams"];
}) {
  const admin = await requireAdminPage("/admin/audit-log");
  const query = parseAuditLogQuery(await searchParams);
  const [result, admins] = await Promise.all([listAdminAuditLogs(admin, query), listAuditAdminOptions(admin)]);
  const filtered = hasAuditFilters(query);

  return (
    <div className="flex flex-col gap-5">
      <AuditLogFilters query={query} admins={admins} />
      <p role="status" className="text-sm text-ink-muted">
        {result.total} {result.total === 1 ? "entry" : "entries"}
      </p>
      {result.items.length === 0 ? (
        <EmptyState
          title={filtered ? "No entries match" : "No activity yet"}
          description={
            filtered
              ? "Try changing or clearing your filters."
              : "Changes made by admins will be recorded here."
          }
          action={
            filtered || query.page > 1 ? (
              <Link href="/admin/audit-log" className={buttonClasses()}>
                <RotateCcw aria-hidden className="size-4" />
                Clear filters
              </Link>
            ) : undefined
          }
        />
      ) : (
        <AuditLogTable items={result.items} />
      )}
      <Pagination
        page={Math.min(result.page, result.totalPages)}
        totalPages={result.totalPages}
        hrefForPage={(p) => `/admin/audit-log${auditLogQueryToSearch(query, { page: p })}`}
      />
    </div>
  );
}

export default function AdminAuditLogPage(props: PageProps<"/admin/audit-log">) {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Audit log</h1>
      <Suspense
        fallback={
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading audit log">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-80 w-full" />
          </div>
        }
      >
        <AuditLogResults searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
