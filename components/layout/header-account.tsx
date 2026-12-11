import { unstable_rethrow } from "next/navigation";
import { AccountMenu } from "@/components/auth/account-menu";
import { LoginMenu } from "@/components/auth/login-menu";
import { CartButton } from "@/components/cart/cart-button";
import { getCurrentUser } from "@/lib/auth/session";

/**
 * Skeleton shown while the session is being read. Includes a cart placeholder
 * so the cart button never flashes for admins (who don't get one).
 */
export function HeaderAccountFallback() {
  return (
    <>
      <div aria-hidden className="size-10 animate-pulse rounded-md bg-brand-50" />
      <div aria-hidden className="h-10 w-10 animate-pulse rounded-md bg-brand-50 sm:w-24" />
    </>
  );
}

/**
 * Async server component: reads the session, so render it inside <Suspense>
 * (cacheComponents). Logged out or anonymous guest -> cart + Login dropdown.
 * Customers -> cart + account menu. Active admins -> account menu only (no cart).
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
      <>
        <CartButton />
        <LoginMenu />
      </>
    );
  }
  const display = user.firstName || user.name || user.email;
  const isAdmin = user.role === "admin";
  return (
    <>
      {isAdmin ? null : <CartButton />}
      <AccountMenu name={display} isAdmin={isAdmin} />
    </>
  );
}
