import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { adminLoginUrl } from "@/lib/auth/redirect";

/**
 * OPTIMISTIC redirect only: checks that a session cookie exists, nothing more.
 * It does not validate the session, role, or status. Real authorization
 * (requireAdminPage / requireAdmin / services) happens in layouts, actions and
 * services, which re-read the user from the database (AUTH-05).
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    const { pathname, search } = request.nextUrl;
    return NextResponse.redirect(new URL(adminLoginUrl(pathname + search), request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
