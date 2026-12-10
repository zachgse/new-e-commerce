// Payment provider contract. Pure types (no secrets); the Maya implementation
// lives in maya-provider.ts (server-only).

/** Online payments are fixed to Philippine pesos. */
export const PAYMENT_CURRENCY = "PHP";

export type CheckoutOrderLine = {
  name: string;
  image: string | null;
  unitPriceCents: number;
  quantity: number;
};

/**
 * Data for a new Maya checkout, built from trusted product rows (never client prices, ORD-13).
 * `id` is the Maya reference number (= the future order id).
 */
export type CheckoutOrder = {
  id: string;
  /** Legacy (orders created before checkout-first payment); unused by the provider. */
  orderNumber?: string;
  contactEmail: string;
  shippingFeeCents: number;
  items: CheckoutOrderLine[];
  /** Stored by Maya and read back at finalize time; the caller must sign it. */
  metadata?: Record<string, unknown>;
  /** App-relative redirect paths; default to the legacy order-page flow. */
  redirectPaths?: { success: string; failure: string; cancel: string };
};

export type CheckoutSession = { checkoutId: string; url: string };

/**
 * What Maya says about an order's payment, collapsed to one state.
 *  - paid:    a PAYMENT_SUCCESS payment exists (amount/currency are Maya's).
 *  - open:    nothing terminal yet and the checkout is still inside its life window.
 *  - failed:  the latest attempt failed (PAYMENT_FAILED / AUTH_FAILED / ACCOUNT_ABUSE).
 *  - expired: expired/cancelled/invalid/voided, or nothing happened past the cutoff.
 */
export type PaymentState =
  // paidCount = number of successful payments Maya holds for the order (>1 = double payment).
  // paymentId = id of the paid payment; Maya uses the CHECKOUT id as the payment id.
  | { status: "paid"; amountCents: number; currency: string; paidCount?: number; paymentId?: string; paidPayments?: PaidPayment[] }
  | { status: "open" }
  | { status: "failed" }
  | { status: "expired" };

/** The order facts needed to look a payment up and judge its age. */
export type PaymentLookup = { id: string; createdAt: Date };

/** One successful Maya payment (its id is the checkout id). */
export type PaidPayment = { id: string; amountCents: number; currency: string };

/** A Maya checkout as read back with the secret key. */
export type CheckoutDetails = {
  checkoutId: string;
  /** The requestReferenceNumber the checkout was created with. */
  referenceNumber: string | null;
  /** Untrusted until its signature is verified. */
  metadata: unknown;
  createdAt: Date | null;
};

export interface PaymentProvider {
  readonly name: "maya";
  createCheckoutSession(order: CheckoutOrder): Promise<CheckoutSession>;
  /** Fetch the payments of an order from the provider (secret key) and map them to one state. */
  getPaymentState(order: PaymentLookup): Promise<PaymentState>;
  /** Fetch a checkout (secret key) incl. the metadata stored at creation; null when unknown. */
  getCheckout(checkoutId: string): Promise<CheckoutDetails | null>;
  /** Resolve a payment id to the order reference it was created for (webhook bodies are untrusted). */
  getPaymentReference(paymentId: string): Promise<string | null>;
}
