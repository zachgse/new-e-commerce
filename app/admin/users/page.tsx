import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { AdminUserFilters } from "@/components/admin/user-filters";
import { UserTable } from "@/components/admin/user-table";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { adminUserQueryToSearch, parseAdminUserQuery } from "@/features/users/query";
import { listAdminUsers } from "@/features/users/service";

export const metadata: Metadata = { title: "Users" };

async function UsersResults({ searchParams }: { searchParams: PageProps<"/admin/users">["searchParams"] }) {
  const admin = await requireAdminPage("/admin/users");
  const query = parseAdminUserQuery(await searchParams);
  const result = await listAdminUsers(admin, query);
  const hasFilters = Boolean(query.q || query.role || query.status || query.includeGuests);

  return (
    <div className="flex flex-col gap-5">
      <AdminUserFilters query={query} />
      <p role="status" className="text-sm text-ink-muted">
        {result.total} {result.total === 1 ? "user" : "users"}
        {query.q ? <> matching &ldquo;{query.q}&rdquo;</> : null}
      </p>
      {result.items.length === 0 ? (
        <EmptyState
          title="No users found"
          description={hasFilters ? "Try changing or clearing your filters." : "No registered users yet."}
          action={
            hasFilters || query.page > 1 ? (
              <Link href="/admin/users" className={buttonClasses()}>
                <RotateCcw aria-hidden className="size-4" />
                Clear filters
              </Link>
            ) : undefined
          }
        />
      ) : (
        <UserTable users={result.items} />
      )}
      <Pagination
        page={Math.min(result.page, result.totalPages)}
        totalPages={result.totalPages}
        hrefForPage={(p) => `/admin/users${adminUserQueryToSearch(query, { page: p })}`}
      />
    </div>
  );
}

export default function AdminUsersPage(props: PageProps<"/admin/users">) {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-2xl font-bold">Users</h1>
      <Suspense
        fallback={
          <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading users">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-80 w-full" />
          </div>
        }
      >
        <UsersResults searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
