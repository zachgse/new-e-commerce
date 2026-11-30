// Client helpers for the checkout idempotency key (ORD double-submit safety).
// One key per checkout attempt, kept in sessionStorage until the order is
// accepted. The key is bound to a fingerprint of the submitted payload, so a
// changed cart/details always gets a fresh key (never returns a stale order).

const STORAGE_KEY = "pasabuy.checkout.attempt";

type Stored = { key: string; fingerprint: string };

export function getAttemptKey(fingerprint: string): string {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Partial<Stored>;
      if (stored.fingerprint === fingerprint && typeof stored.key === "string") {
        return stored.key;
      }
    }
    const key = crypto.randomUUID();
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ key, fingerprint } satisfies Stored));
    return key;
  } catch {
    // sessionStorage unavailable: the pending state still blocks double clicks.
    return crypto.randomUUID();
  }
}

export function clearAttemptKey(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
