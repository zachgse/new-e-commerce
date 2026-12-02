// createRateLimiter instances are isolated from each other and from the default store.
import { describe, expect, it, vi } from "vitest";
import { consumeRateLimit, createRateLimiter, resetRateLimits } from "@/lib/rate-limit";

describe("createRateLimiter isolation", () => {
  it("two limiters do not share counts for the same key", () => {
    const a = createRateLimiter();
    const b = createRateLimiter();
    expect(a.consume("k", 1, 60_000)).toBe(true);
    expect(a.consume("k", 1, 60_000)).toBe(false);
    expect(b.consume("k", 1, 60_000)).toBe(true);
    expect(b.consume("k", 1, 60_000)).toBe(false);
  });

  it("a limiter does not share counts with the default consumeRateLimit store", () => {
    resetRateLimits();
    const a = createRateLimiter();
    expect(consumeRateLimit("shared", 1, 60_000)).toBe(true);
    expect(a.consume("shared", 1, 60_000)).toBe(true);
    expect(consumeRateLimit("shared", 1, 60_000)).toBe(false);
  });

  it("reset on one limiter leaves the others untouched", () => {
    resetRateLimits();
    const a = createRateLimiter();
    const b = createRateLimiter();
    a.consume("k", 1, 60_000);
    b.consume("k", 1, 60_000);
    consumeRateLimit("k", 1, 60_000);
    a.reset();
    expect(a.consume("k", 1, 60_000)).toBe(true);
    expect(b.consume("k", 1, 60_000)).toBe(false);
    expect(consumeRateLimit("k", 1, 60_000)).toBe(false);
    resetRateLimits();
  });

  it("flooding another limiter past 10k keys does not evict a default-store key", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      resetRateLimits();
      expect(consumeRateLimit("lookup:ip:x", 1, 3_600_000)).toBe(true);
      expect(consumeRateLimit("lookup:ip:x", 1, 3_600_000)).toBe(false);

      const flood = createRateLimiter();
      for (let i = 0; i < 25_000; i++) flood.consume(`ip:${i}`, 60, 3_600_000);

      // Still limited: the budget was not evicted by the flood.
      expect(consumeRateLimit("lookup:ip:x", 1, 3_600_000)).toBe(false);
    } finally {
      resetRateLimits();
      vi.useRealTimers();
    }
  });

  it("the cap still applies within one limiter (oldest keys are dropped)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const l = createRateLimiter();
      expect(l.consume("first", 1, 3_600_000)).toBe(true);
      expect(l.consume("first", 1, 3_600_000)).toBe(false);
      for (let i = 0; i < 12_000; i++) l.consume(`k:${i}`, 1, 3_600_000);
      // "first" was oldest, so it was evicted and starts a fresh window.
      expect(l.consume("first", 1, 3_600_000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
