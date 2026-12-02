import { unstable_rethrow } from "next/navigation";
import { AccountMenu } from "@/components/auth/account-menu";
import { LoginMenu } from "@/components/auth/login-menu";
import { getCurrentUser } from "@/lib/auth/session";

/** Skeleton shown while the session is being read. */
export function HeaderAccountFallback() {
  return <div aria-hidden className="h-10 w-10 animate-pulse rounded-md bg-brand-50 sm:w-24" />;
}

/**
 * Async server component: reads the session, so render it inside <Suspense>
 * (cacheComponents). Logged out or anonymous guest -> Login dropdown.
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
    return <LoginMenu />;
  }
  const display = user.firstName || user.name || user.email;
  return <AccountMenu name={display} isAdmin={user.role === "admin"} />;
}
