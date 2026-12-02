import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { UserRole, UserStatus } from "@/lib/domain/constants";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { getAuth } from "./server";
import { adminLoginUrl, loginUrl } from "./redirect";

export type AppUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  name: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  isAnonymous: boolean;
};

/**
 * Current user or null. The session proves identity only; role/status are
 * re-read from the database on every call (no cookie cache), so a demoted or
 * deactivated user loses access immediately. Memoized per request.
 * Must be called in a request scope (inside <Suspense> for cached layouts).
 */
export const getCurrentUser = cache(async (): Promise<AppUser | null> => {
  // Session validation checks expiry against the current time (new Date()), so it is
  // request-time work. With partialPrefetching, headers() alone no longer defers the
  // App Shell prerender, so opt out explicitly. Resolves immediately in actions/handlers.
  await connection();
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session?.user?.id) return null;
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      lastName: users.lastName,
      name: users.name,
      phone: users.phone,
      role: users.role,
      status: users.status,
      isAnonymous: users.isAnonymous,
    })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  return row ? (row as AppUser) : null;
});

/** Any signed-in, active user, including anonymous guests (D11). */
export async function requireUser(): Promise<AppUser> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (user.status !== "active") throw new ForbiddenError("This account has been deactivated.");
  return user;
}

/** Signed-in, active, non-anonymous user. */
export async function requireRegisteredUser(): Promise<AppUser> {
  const user = await requireUser();
  if (user.isAnonymous) throw new UnauthorizedError("Please log in or create an account to continue.");
  return user;
}

/** Active admin. Use at the top of every admin action/service entry point. */
export async function requireAdmin(): Promise<AppUser> {
  const user = await requireRegisteredUser();
  if (user.role !== "admin") throw new ForbiddenError();
  return user;
}

// ---- Page variants (server components / layouts): redirect instead of throw.

export async function requireUserPage(nextPath: string): Promise<AppUser> {
  const user = await getCurrentUser();
  if (!user || user.status !== "active") redirect(loginUrl(nextPath));
  return user;
}

export async function requireRegisteredUserPage(nextPath: string): Promise<AppUser> {
  const user = await getCurrentUser();
  if (!user || user.isAnonymous || user.status !== "active") redirect(loginUrl(nextPath));
  return user;
}

/** Not signed in -> admin login; signed in but not admin -> 404 (don't reveal /admin). */
export async function requireAdminPage(nextPath = "/admin"): Promise<AppUser> {
  const user = await getCurrentUser();
  if (!user || user.isAnonymous || user.status !== "active") redirect(adminLoginUrl(nextPath));
  if (user.role !== "admin") notFound();
  return user;
}
