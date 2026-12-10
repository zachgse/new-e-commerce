// Pure mapping of Maya payment records to one PaymentState (ORD-11, ORD-12, D4).
// Only PAYMENT_SUCCESS (or isPaid + CAPTURED/DONE) is paid; AUTHORIZED is never paid.
import { describe, expect, it } from "vitest";
import { CHECKOUT_LIFE_MS, mapMayaPayments, type MayaPayment } from "@/features/payments/maya-state";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const MIN = 60_000;
const at = (min: number) => new Date(T0.getTime() + min * MIN);
const iso = (min: number) => at(min).toISOString();
const pay = (status: string, over: Partial<MayaPayment> = {}): MayaPayment => ({
  id: `p_${status}`,
  status,
  amount: 100,
  currency: "PHP",
  createdAt: iso(1),
  updatedAt: iso(2),
  ...over,
});
const map = (payments: MayaPayment[], nowMin: number) =>
  mapMayaPayments(payments, { orderCreatedAt: T0, now: at(nowMin) });

describe("constants", () => {
  it("a checkout window is 65 minutes (60 min life + 5 min slack)", () => {
    expect(CHECKOUT_LIFE_MS).toBe(65 * MIN);
  });
});

describe("paid", () => {
  it("PAYMENT_SUCCESS is paid, carrying amount in cents and currency", () => {
    expect(map([pay("PAYMENT_SUCCESS", { amount: 100.5 })], 5)).toEqual({
      status: "paid",
      amountCents: 10050,
      currency: "PHP",
      paidCount: 1,
    });
  });

  it("paidCount is 1 for one success and 2 for two successes", () => {
    expect(map([pay("PAYMENT_SUCCESS")], 5)).toMatchObject({ paidCount: 1 });
    const two = [pay("PAYMENT_SUCCESS", { id: "a" }), pay("PAYMENT_SUCCESS", { id: "b" })];
    expect(map(two, 5)).toMatchObject({ status: "paid", paidCount: 2 });
  });

  it("paidCount counts isPaid + CAPTURED/DONE too, but not failed, authorized or expired payments", () => {
    const list = [
      pay("PAYMENT_SUCCESS", { id: "a" }),
      pay("CAPTURED", { id: "b", isPaid: true }),
      pay("PAYMENT_FAILED", { id: "c" }),
      pay("AUTHORIZED", { id: "d", isPaid: true }),
      pay("PAYMENT_EXPIRED", { id: "e" }),
      pay("DONE", { id: "f" }), // no isPaid flag
    ];
    expect(map(list, 5)).toMatchObject({ status: "paid", paidCount: 2 });
  });

  it("converts fractional pesos to exact cents (no float drift)", () => {
    expect(map([pay("PAYMENT_SUCCESS", { amount: 19.99 })], 5)).toMatchObject({ amountCents: 1999 });
    expect(map([pay("PAYMENT_SUCCESS", { amount: 0.29 })], 5)).toMatchObject({ amountCents: 29 });
    expect(map([pay("PAYMENT_SUCCESS", { amount: 1.15 })], 5)).toMatchObject({ amountCents: 115 });
  });

  it("any PAYMENT_SUCCESS wins even if a later attempt failed or expired", () => {
    const list = [
      pay("PAYMENT_SUCCESS", { createdAt: iso(1), updatedAt: iso(2) }),
      pay("PAYMENT_FAILED", { id: "b", createdAt: iso(10), updatedAt: iso(11) }),
      pay("PAYMENT_EXPIRED", { id: "c", createdAt: iso(20), updatedAt: iso(21) }),
    ];
    expect(map(list, 30)).toMatchObject({ status: "paid" });
  });

  it("PAYMENT_SUCCESS is paid even after the checkout window has passed", () => {
    expect(map([pay("PAYMENT_SUCCESS")], 500)).toMatchObject({ status: "paid" });
  });

  it.each(["CAPTURED", "DONE"])("isPaid true with %s is paid", (status) => {
    expect(map([pay(status, { isPaid: true })], 5)).toMatchObject({ status: "paid", amountCents: 10000 });
  });

  it.each(["CAPTURED", "DONE"])("%s without isPaid is NOT paid (needs review, open)", (status) => {
    expect(map([pay(status)], 500)).toEqual({ status: "open" });
    expect(map([pay(status, { isPaid: false })], 500)).toEqual({ status: "open" });
  });

  it("isPaid on a non-capture status (e.g. PAYMENT_FAILED) is not paid", () => {
    expect(map([pay("PAYMENT_FAILED", { isPaid: true })], 5)).toEqual({ status: "failed" });
  });

  it("AUTHORIZED is never paid, even with isPaid true, and never auto-expires", () => {
    expect(map([pay("AUTHORIZED", { isPaid: true })], 5)).toEqual({ status: "open" });
    expect(map([pay("AUTHORIZED")], 5000)).toEqual({ status: "open" });
  });

  it("a missing amount on a paid record yields NaN cents (so the order-level amount check rejects it)", () => {
    const r = map([pay("PAYMENT_SUCCESS", { amount: undefined })], 5);
    expect(r.status).toBe("paid");
    expect(Number.isNaN((r as { amountCents: number }).amountCents)).toBe(true);
  });

  it("a missing currency is reported as an empty string (never a default PHP)", () => {
    expect(map([pay("PAYMENT_SUCCESS", { currency: undefined })], 5)).toMatchObject({ currency: "" });
  });
});

describe("no payments yet", () => {
  it("is open before the 65 min cutoff", () => {
    expect(map([], 0)).toEqual({ status: "open" });
    expect(map([], 64)).toEqual({ status: "open" });
  });

  it("is open exactly at the cutoff and expired just after it", () => {
    expect(map([], 65)).toEqual({ status: "open" });
    expect(mapMayaPayments([], { orderCreatedAt: T0, now: new Date(T0.getTime() + CHECKOUT_LIFE_MS + 1) })).toEqual({
      status: "expired",
    });
  });

  it("is expired well after the cutoff", () => {
    expect(map([], 66)).toEqual({ status: "expired" });
    expect(map([], 10_000)).toEqual({ status: "expired" });
  });
});

describe("terminal failure", () => {
  it.each(["PAYMENT_FAILED", "ACCOUNT_ABUSE"])("latest %s is failed (even inside the window)", (status) => {
    expect(map([pay(status)], 5)).toEqual({ status: "failed" });
  });
});

describe("terminal expiry", () => {
  it.each(["PAYMENT_EXPIRED", "PAYMENT_CANCELLED", "PAYMENT_INVALID", "VOIDED", "CAPTURE_HOLD_EXPIRED"])(
    "latest %s is expired (even inside the window)",
    (status) => {
      expect(map([pay(status)], 5)).toEqual({ status: "expired" });
    },
  );
});

describe("states that need an admin, never auto-expired", () => {
  it.each(["AUTHORIZED", "REFUNDED", "CAPTURED", "DONE"])("%s without payment is open at any time", (status) => {
    expect(map([pay(status)], 5)).toEqual({ status: "open" });
    expect(map([pay(status)], 100_000)).toEqual({ status: "open" });
  });
});

describe("AUTH_FAILED is not terminal", () => {
  it("is open inside the window", () => {
    expect(map([pay("AUTH_FAILED", { createdAt: iso(1), updatedAt: iso(2) })], 30)).toEqual({ status: "open" });
  });

  it("is expired once past max(order+65m, lastUpdate+20m)", () => {
    expect(map([pay("AUTH_FAILED", { createdAt: iso(1), updatedAt: iso(2) })], 66)).toEqual({ status: "expired" });
  });

  it("stays open past the window while the last update is recent (update+20m wins)", () => {
    const p = pay("AUTH_FAILED", { createdAt: iso(60), updatedAt: iso(70) });
    expect(map([p], 85)).toEqual({ status: "open" }); // 85 < 70 + 20 = 90
    expect(map([p], 90)).toEqual({ status: "open" }); // boundary is inclusive
    expect(map([p], 91)).toEqual({ status: "expired" });
  });

  it("is never reported as failed", () => {
    expect(map([pay("AUTH_FAILED")], 5).status).not.toBe("failed");
    expect(map([pay("AUTH_FAILED")], 500).status).not.toBe("failed");
  });
});

describe("in-progress statuses", () => {
  it.each(["PENDING_TOKEN", "PENDING_PAYMENT", "FOR_AUTHENTICATION", "UNKNOWN_STATUS"])(
    "%s is open in the window and expired after it",
    (status) => {
      expect(map([pay(status)], 10)).toEqual({ status: "open" });
      expect(map([pay(status, { createdAt: iso(1), updatedAt: iso(2) })], 120)).toEqual({ status: "expired" });
    },
  );

  it("with unparsable timestamps falls back to the order window", () => {
    const p = pay("FOR_AUTHENTICATION", { createdAt: "garbage", updatedAt: undefined });
    expect(map([p], 10)).toEqual({ status: "open" });
    expect(map([p], 66)).toEqual({ status: "expired" });
  });
});

describe("latest attempt wins", () => {
  it("a later PAYMENT_FAILED beats an earlier PAYMENT_EXPIRED (by updatedAt)", () => {
    const list = [
      pay("PAYMENT_EXPIRED", { id: "a", createdAt: iso(1), updatedAt: iso(2) }),
      pay("PAYMENT_FAILED", { id: "b", createdAt: iso(1), updatedAt: iso(9) }),
    ];
    expect(map(list, 10)).toEqual({ status: "failed" });
    expect(map([...list].reverse(), 10)).toEqual({ status: "failed" });
  });

  it("a later retry in progress beats an earlier failed attempt", () => {
    const list = [
      pay("PAYMENT_FAILED", { id: "a", createdAt: iso(1), updatedAt: iso(2) }),
      pay("FOR_AUTHENTICATION", { id: "b", createdAt: iso(5), updatedAt: iso(6) }),
    ];
    expect(map(list, 10)).toEqual({ status: "open" });
  });

  it("uses createdAt when it is newer than updatedAt", () => {
    const list = [
      pay("PAYMENT_EXPIRED", { id: "a", createdAt: iso(1), updatedAt: iso(2) }),
      pay("PAYMENT_FAILED", { id: "b", createdAt: iso(8), updatedAt: iso(3) }),
    ];
    expect(map(list, 10)).toEqual({ status: "failed" });
  });

  it("an earlier failure followed by a later AUTHORIZED is open, not failed", () => {
    const list = [
      pay("PAYMENT_FAILED", { id: "a", createdAt: iso(1), updatedAt: iso(2) }),
      pay("AUTHORIZED", { id: "b", createdAt: iso(3), updatedAt: iso(4) }),
    ];
    expect(map(list, 500)).toEqual({ status: "open" });
  });

  it("ties on timestamps are stable (the later list entry is used)", () => {
    const a = pay("PAYMENT_EXPIRED", { id: "a" });
    const b = pay("PAYMENT_FAILED", { id: "b" });
    expect(map([a, b], 10)).toEqual({ status: "failed" });
    expect(map([b, a], 10)).toEqual({ status: "expired" });
  });
});
