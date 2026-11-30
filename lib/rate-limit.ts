import "server-only";

// Fixed-window rate limiter backed by an in-memory Map.
// NOTE: state is per process. On multi-instance / serverless deployments each
// instance counts separately, so use a shared store (Redis, etc.) there.

type Entry = { count: number; resetAt: number };

const buckets = new Map<string, Entry>();
const MAX_BUCKETS = 10_000;
let lastSweep = 0;

function sweep(now: number): void {
  if (now - lastSweep < 60_000 && buckets.size < MAX_BUCKETS) return;
  lastSweep = now;
  for (const [key, entry] of buckets) if (entry.resetAt <= now) buckets.delete(key);
  // Hard cap against key-flooding: drop the oldest entries.
  if (buckets.size >= MAX_BUCKETS) {
    for (const key of buckets.keys()) {
      buckets.delete(key);
      if (buckets.size < MAX_BUCKETS / 2) break;
    }
  }
}

/**
 * Records one attempt for `key` and returns whether it is allowed.
 * Allows up to `limit` attempts per `windowMs`.
 */
export function consumeRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  sweep(now);
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

/** Test helper. */
export function resetRateLimits(): void {
  buckets.clear();
  lastSweep = 0;
}

/** Best-effort client IP from proxy headers (first hop of x-forwarded-for). */
export function clientIpFrom(headers: Pick<Headers, "get">): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}
