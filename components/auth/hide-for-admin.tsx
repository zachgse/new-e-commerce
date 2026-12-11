import { Suspense, type ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";

async function HideForAdminInner({ children }: { children: ReactNode }) {
  let user = null;
  try {
    user = await getCurrentUser();
  } catch (err) {
    unstable_rethrow(err); // keep prerender/dynamic bailouts working
    console.error("[hide-for-admin] could not read session", err);
  }
  if (user && !user.isAnonymous && user.status === "active" && user.role === "admin") {
    return null;
  }
  return children;
}

/**
 * Hides customer-only UI (add to cart, "My account") from active admins.
 * UI convenience only; it is not authorization. The session is read at request
 * time inside its own <Suspense>, so cached/prerendered parents stay static.
 * Do not use inside "use cache" functions.
 */
export function HideForAdmin({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return (
    <Suspense fallback={fallback}>
      <HideForAdminInner>{children}</HideForAdminInner>
    </Suspense>
  );
}
