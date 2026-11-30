import type { ReactNode } from "react";
import Link from "next/link";
import { Store } from "lucide-react";
import { requireAdminPage } from "@/lib/auth/session";
import { Skeleton } from "@/components/ui/skeleton";
import { buttonClasses } from "@/components/ui/button";
import { AdminNav } from "./admin-nav";

/** Async: reads the session, so it must render inside <Suspense>. */
export async function AdminShell({ children }: { children: ReactNode }) {
  // Authoritative server check (re-reads role/status from the DB). Every
  // admin action and service re-checks on its own (AUTH-05).
  const admin = await requireAdminPage("/admin");
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">Admin dashboard</p>
          <p className="text-lg font-semibold">{admin.name || admin.email}</p>
        </div>
        <Link href="/" className={buttonClasses({ variant: "outline", size: "sm" })}>
          <Store aria-hidden className="size-4" />
          View store
        </Link>
      </header>
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <AdminNav />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

export function AdminShellSkeleton() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6" aria-busy="true">
      <div className="mb-6 flex items-center justify-between border-b border-line pb-4">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="flex flex-col gap-6 lg:flex-row">
        <Skeleton className="h-10 w-full lg:h-44 lg:w-56" />
        <Skeleton className="h-96 flex-1" />
      </div>
    </div>
  );
}
