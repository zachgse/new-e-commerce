"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-fetches the server component data a few times (e.g. while waiting for the
 * Stripe webhook to mark an order paid). Stops after `maxTries`.
 */
export function AutoRefresh({
  intervalMs = 3000,
  maxTries = 10,
}: {
  intervalMs?: number;
  maxTries?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    let tries = 0;
    const id = window.setInterval(() => {
      tries += 1;
      router.refresh();
      if (tries >= maxTries) window.clearInterval(id);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [router, intervalMs, maxTries]);
  return null;
}
