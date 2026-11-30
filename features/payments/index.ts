import "server-only";
import { isStripeEnabled, stripeProvider } from "./stripe-provider";
import type { PaymentProvider } from "./types";

export { isStripeEnabled } from "./stripe-provider";
export type { CheckoutOrder, CheckoutSession, CheckoutSessionState, PaymentProvider } from "./types";

/** Provider for online payments, or null when Stripe is not configured. */
export function getPaymentProvider(): PaymentProvider | null {
  return isStripeEnabled() ? stripeProvider : null;
}
