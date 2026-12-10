// Pure mapping from Maya payment records to one PaymentState. No secrets, no I/O,
// so it is unit-testable. Only PAYMENT_SUCCESS means paid (Checkout auto-captures);
// AUTHORIZED is never treated as paid.
import type { PaymentState } from "./types";

export type MayaPayment = {
  id?: string;
  isPaid?: boolean;
  status: string;
  amount?: number;
  currency?: string;
  createdAt?: string;
  updatedAt?: string;
};

/** A checkout lives 1 hour; +5 min slack for clock skew and order-vs-checkout creation gap. */
export const CHECKOUT_LIFE_MS = 65 * 60 * 1000;
/** Authentication may run 15 min past the checkout window; judge a stuck attempt by its last update. */
const ATTEMPT_IDLE_MS = 20 * 60 * 1000;

// AUTH_FAILED (e.g. a wrong 3DS password) is NOT terminal: the buyer may retry within
// the same checkout, so it is handled as in-progress and expires via the window below.
const FAILED = new Set(["PAYMENT_FAILED", "ACCOUNT_ABUSE"]);
const EXPIRED = new Set([
  "PAYMENT_EXPIRED",
  "PAYMENT_CANCELLED",
  "PAYMENT_INVALID",
  "VOIDED",
  "CAPTURE_HOLD_EXPIRED",
]);
/** Money may have moved in ways we do not auto-handle: never auto-cancel, leave to an admin. */
const NEEDS_REVIEW = new Set(["AUTHORIZED", "CAPTURED", "DONE", "REFUNDED"]);
const PAID_BY_FLAG = new Set(["PAYMENT_SUCCESS", "CAPTURED", "DONE"]);

const time = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

function isPaid(p: MayaPayment): boolean {
  if (p.status === "PAYMENT_SUCCESS") return true;
  return p.isPaid === true && PAID_BY_FLAG.has(p.status);
}

export function mapMayaPayments(
  payments: MayaPayment[],
  ctx: { orderCreatedAt: Date; now: Date },
): PaymentState {
  const paidPayments = payments.filter(isPaid);
  const paid = paidPayments[0];
  if (paid) {
    return {
      status: "paid",
      amountCents: Math.round((paid.amount ?? Number.NaN) * 100),
      currency: paid.currency ?? "",
      paidCount: paidPayments.length,
    };
  }

  const cutoff = ctx.orderCreatedAt.getTime() + CHECKOUT_LIFE_MS;
  const now = ctx.now.getTime();
  if (payments.length === 0) return now > cutoff ? { status: "expired" } : { status: "open" };

  // Latest attempt wins (a customer can retry within one checkout). Stable on ties.
  const latest = payments.reduce((a, b) =>
    Math.max(time(b.updatedAt), time(b.createdAt)) >= Math.max(time(a.updatedAt), time(a.createdAt))
      ? b
      : a,
  );
  if (FAILED.has(latest.status)) return { status: "failed" };
  if (EXPIRED.has(latest.status)) return { status: "expired" };
  if (NEEDS_REVIEW.has(latest.status)) return { status: "open" };

  // In-progress attempt: expire only when the window AND the attempt's idle time are both over.
  const lastActivity = Math.max(time(latest.updatedAt), time(latest.createdAt));
  const attemptDeadline = lastActivity > 0 ? lastActivity + ATTEMPT_IDLE_MS : 0;
  return now > Math.max(cutoff, attemptDeadline) ? { status: "expired" } : { status: "open" };
}
