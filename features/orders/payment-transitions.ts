// Allowed MANUAL (admin) payment status transitions. Pure module.
// Stripe webhook updates are handled separately (unpaid|failed -> paid,
// unpaid -> failed) and are idempotent.
import type { PaymentStatus } from "@/lib/domain/constants";

export const PAYMENT_STATUS_TRANSITIONS: Readonly<
  Record<PaymentStatus, readonly PaymentStatus[]>
> = {
  unpaid: ["paid", "failed"],
  failed: ["paid", "unpaid"],
  paid: ["refunded", "partially_refunded"],
  partially_refunded: ["refunded"],
  refunded: [],
};

export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_STATUS_TRANSITIONS[from].includes(to);
}
