import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { LogIn } from "lucide-react";
import { AccountMenu } from "@/components/auth/account-menu";
import { getCurrentUser } from "@/lib/auth/session";

const loginLink =
  "inline-flex h-10 items-center gap-2 rounded-md bg-brand px-3 text-sm font-medium text-white transition-colors hover:bg-brand-hover";

/** Skeleton shown while the session is being read. */
export function HeaderAccountFallback() {
  return <div aria-hidden className="h-10 w-10 animate-pulse rounded-md bg-brand-50 sm:w-24" />;
}

/**
 * Async server component: reads the session, so render it inside <Suspense>
 * (cacheComponents). Logged out or anonymous guest -> Login link.
 */
export async function HeaderAccount() {
  let user = null;
  try {
    user = await getCurrentUser();
  } catch (err) {
    unstable_rethrow(err); // keep prerender/dynamic bailouts working
    console.error("[header] could not read session", err);
  }
  if (!user || user.isAnonymous || user.status !== "active") {
    return (
      <Link href="/login" className={loginLink}>
        <LogIn aria-hidden className="size-4" />
        <span className="hidden sm:inline">Login</span>
        <span className="sr-only sm:hidden">Login</span>
      </Link>
    );
  }
  const display = user.firstName || user.name || user.email;
  return <AccountMenu name={display} isAdmin={user.role === "admin"} />;
}
