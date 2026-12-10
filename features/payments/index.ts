import "server-only";
import { isMayaEnabled, mayaProvider } from "./maya-provider";
import type { PaymentProvider } from "./types";

export { isMayaEnabled } from "./maya-provider";
export { PAYMENT_CURRENCY } from "./types";
export type {
  CheckoutOrder,
  CheckoutDetails,
  CheckoutSession,
  PaymentLookup,
  PaymentProvider,
  PaymentState,
} from "./types";

/** Provider for online payments, or null when Maya is not configured (online checkout is then unavailable). */
export function getPaymentProvider(): PaymentProvider | null {
  return isMayaEnabled() ? mayaProvider : null;
}
