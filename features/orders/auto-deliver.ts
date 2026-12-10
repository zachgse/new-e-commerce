// Pure module (client + server): the auto-delivery window (D17).

/** Shipped orders are marked delivered automatically this many days after shipping. */
export const AUTO_DELIVER_AFTER_DAYS = 7;

/** Max orders one cron run processes. */
export const AUTO_DELIVER_BATCH_LIMIT = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

export function autoDeliverAt(shippedAt: Date, days = AUTO_DELIVER_AFTER_DAYS): Date {
  return new Date(shippedAt.getTime() + days * DAY_MS);
}
