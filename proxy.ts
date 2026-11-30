import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

/**
 * OPTIMISTIC redirect only: checks that a session cookie exists, nothing more.
 * It does not validate the session, role, or status. Real authorization
 * (requireAdminPage / requireAdmin / services) happens in layouts, actions and
 * services, which re-read the user from the database (AUTH-05).
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    const { pathname, search } = request.nextUrl;
    const url = new URL("/login", request.url);
    url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
