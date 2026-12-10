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

/** Snapshot data from the saved order; never client input (ORD-13). */
export type CheckoutOrder = {
  id: string;
  orderNumber: string;
  contactEmail: string;
  shippingFeeCents: number;
  items: CheckoutOrderLine[];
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
  | { status: "paid"; amountCents: number; currency: string; paidCount?: number }
  | { status: "open" }
  | { status: "failed" }
  | { status: "expired" };

/** The order facts needed to look a payment up and judge its age. */
export type PaymentLookup = { id: string; createdAt: Date };

export interface PaymentProvider {
  readonly name: "maya";
  createCheckoutSession(order: CheckoutOrder): Promise<CheckoutSession>;
  /** Fetch the payments of an order from the provider (secret key) and map them to one state. */
  getPaymentState(order: PaymentLookup): Promise<PaymentState>;
  /** Resolve a payment id to the order reference it was created for (webhook bodies are untrusted). */
  getPaymentReference(paymentId: string): Promise<string | null>;
}
