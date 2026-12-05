import type { ReactNode } from "react";
import Link from "next/link";
import { Store } from "lucide-react";
import { requireAdminPage } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { Skeleton } from "@/components/ui/skeleton";
import { buttonClasses } from "@/components/ui/button";
import { AdminAssistant } from "./assistant/admin-assistant";
import { AdminNav, AdminNavToggle } from "./admin-nav";

/** Decided on the server (D14): the panel is not rendered at all without a Gemini key. */
function assistantConfigured(): boolean {
  try {
    return Boolean(getEnv().GEMINI_API_KEY);
  } catch {
    return false;
  }
}

/**
 * Async: reads the session, so it must render inside <Suspense>.
 * Below lg the nav is an icon toggler (left of the title) opening a left
 * drawer; from lg the sidebar is shown in the body row.
 */
export async function AdminShell({ children }: { children: ReactNode }) {
  // Authoritative server check (re-reads role/status from the DB). Every
  // admin action and service re-checks on its own (AUTH-05).
  const admin = await requireAdminPage("/admin");
  return (
    <>
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex items-center gap-2">
            <AdminNavToggle />
            <div>
              <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">Admin dashboard</p>
              <p className="text-lg font-semibold">{admin.name || admin.email}</p>
            </div>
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
      {assistantConfigured() ? <AdminAssistant /> : null}
    </>
  );
}

export function AdminShellSkeleton() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6" aria-busy="true">
      <div className="mb-6 flex items-center justify-between border-b border-line pb-4">
        <div className="flex items-center gap-2">
          <Skeleton className="size-10 lg:hidden" />
          <Skeleton className="h-10 w-48" />
        </div>
        <Skeleton className="h-8 w-28" />
      </div>
      <div className="flex flex-col gap-6 lg:flex-row">
        <Skeleton className="hidden lg:block lg:h-44 lg:w-56" />
        <Skeleton className="h-96 flex-1" />
      </div>
    </div>
  );
}
