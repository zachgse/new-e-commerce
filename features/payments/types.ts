// Payment provider contract. Pure types (no secrets); the Stripe
// implementation lives in stripe-provider.ts (server-only).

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

export type CheckoutSession = { sessionId: string; url: string };

/** Current state of a stored Checkout session. `open` sessions can still be paid at `url`. */
export type CheckoutSessionState =
  | { status: "open"; url: string }
  | { status: "complete" | "expired" };

export interface PaymentProvider {
  readonly name: "stripe";
  createCheckoutSession(order: CheckoutOrder): Promise<CheckoutSession>;
  /** Fetch a stored session so an unpaid order can be resumed ("Pay now"). */
  getCheckoutSession(sessionId: string): Promise<CheckoutSessionState>;
  /** Best effort: stop an unpaid session from being paid (e.g. order cancelled). */
  expireCheckoutSession(sessionId: string): Promise<void>;
}
