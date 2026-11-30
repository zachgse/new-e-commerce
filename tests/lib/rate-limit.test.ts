// Guest lookup rate limiting building blocks (decisions.md "Order lifecycle notes").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIpFrom, consumeRateLimit, resetRateLimits } from "@/lib/rate-limit";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  resetRateLimits();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("consumeRateLimit", () => {
  it("allows up to `limit` attempts in a window, then blocks", () => {
    for (let i = 0; i < 3; i++) expect(consumeRateLimit("k", 3, 1000)).toBe(true);
    expect(consumeRateLimit("k", 3, 1000)).toBe(false);
    expect(consumeRateLimit("k", 3, 1000)).toBe(false);
  });

  it("keys are independent", () => {
    expect(consumeRateLimit("a", 1, 1000)).toBe(true);
    expect(consumeRateLimit("a", 1, 1000)).toBe(false);
    expect(consumeRateLimit("b", 1, 1000)).toBe(true);
  });

  it("the window expires and the counter starts again", () => {
    expect(consumeRateLimit("k", 1, 1000)).toBe(true);
    expect(consumeRateLimit("k", 1, 1000)).toBe(false);
    vi.advanceTimersByTime(999);
    expect(consumeRateLimit("k", 1, 1000)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(consumeRateLimit("k", 1, 1000)).toBe(true);
    expect(consumeRateLimit("k", 1, 1000)).toBe(false);
  });

  it("blocked attempts do not extend the window (fixed window)", () => {
    consumeRateLimit("k", 1, 1000);
    vi.advanceTimersByTime(600);
    consumeRateLimit("k", 1, 1000);
    vi.advanceTimersByTime(400);
    expect(consumeRateLimit("k", 1, 1000)).toBe(true);
  });

  it("resetRateLimits clears all state", () => {
    consumeRateLimit("k", 1, 1000);
    expect(consumeRateLimit("k", 1, 1000)).toBe(false);
    resetRateLimits();
    expect(consumeRateLimit("k", 1, 1000)).toBe(true);
  });

  it("survives key flooding (memory cap) without throwing", () => {
    for (let i = 0; i < 10_500; i++) consumeRateLimit(`flood:${i}`, 1, 60_000);
    expect(consumeRateLimit("after", 1, 1000)).toBe(true);
  });
});

describe("clientIpFrom", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  it("uses the first hop of x-forwarded-for, trimmed", () => {
    expect(clientIpFrom(h({ "x-forwarded-for": " 1.2.3.4 , 5.6.7.8" }))).toBe("1.2.3.4");
  });
  it("prefers x-forwarded-for over x-real-ip", () => {
    expect(clientIpFrom(h({ "x-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2" }))).toBe("1.1.1.1");
  });
  it("falls back to x-real-ip", () => {
    expect(clientIpFrom(h({ "x-real-ip": " 9.9.9.9 " }))).toBe("9.9.9.9");
  });
  it("falls back to 'unknown'", () => {
    expect(clientIpFrom(h({}))).toBe("unknown");
    expect(clientIpFrom(h({ "x-forwarded-for": "" }))).toBe("unknown");
  });
});
