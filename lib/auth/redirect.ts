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

export function loginUrl(nextPath: string): string {
  const safe = safeNextPath(nextPath, "");
  return safe && safe !== "/" ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}
