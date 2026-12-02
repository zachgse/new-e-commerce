/**
 * Only same-origin relative paths are allowed as post-login targets
 * (rejects absolute URLs, "//host", "/\host", and control characters).
 */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || typeof next !== "string") return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  for (const ch of next) {
    if (ch.charCodeAt(0) < 0x20 || ch === "\\") return fallback;
  }
  return next;
}

export function adminLoginUrl(nextPath: string): string {
  const safe = safeNextPath(nextPath, "");
  return safe && safe !== "/admin" ? `/admin-login?next=${encodeURIComponent(safe)}` : "/admin-login";
}

/**
 * There is no login page: `?login=1` on any URL opens the header's login
 * dropdown. `login_next` is where to land after sign-in. Better Auth appends
 * `error` (and `error_description`) when an OAuth sign-in fails.
 */
export const LOGIN_PARAM = "login";
export const LOGIN_NEXT_PARAM = "login_next";
const LOGIN_KEYS = [LOGIN_PARAM, LOGIN_NEXT_PARAM, "error", "error_description"];

/** `search` without the login-dropdown params (keeps a leading "?" if non-empty). */
export function stripLoginParams(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has(LOGIN_PARAM)) return params.size ? `?${params}` : "";
  for (const k of LOGIN_KEYS) params.delete(k);
  return params.size ? `?${params}` : "";
}

/** URL of `pathname + search` with the login dropdown open, landing on `next` after sign-in. */
export function loginHref(pathname: string, search = "", next?: string): string {
  const params = new URLSearchParams(stripLoginParams(search));
  params.set(LOGIN_PARAM, "1");
  const safe = safeNextPath(next, "");
  if (safe && safe !== "/") params.set(LOGIN_NEXT_PARAM, safe);
  return `${pathname}?${params}`;
}

/** Server redirect target for pages that need a signed-in user: the home page with the dropdown open. */
export function loginUrl(nextPath: string): string {
  return loginHref("/", "", nextPath);
}
