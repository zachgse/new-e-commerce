// UI-safe DTOs and shared order types. Pure module (client + server).
// Money is integer cents; dates are ISO-8601 UTC strings. Day boundaries ("today", report days) are
// Asia/Manila (STORE_TIME_ZONE).
import type {
  Courier,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  UserRole,
} from "@/lib/domain/constants";

/** Who performs an order operation. `system` = webhooks/jobs (no user row). */
export type OrderActor =
  | { id: string; role: UserRole; status?: string }
  | { id: null; role: "system" };

export const SYSTEM_ACTOR = { id: null, role: "system" } as const satisfies OrderActor;

export type OrderSummaryDto = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  totalCents: number;
  itemCount: number;
  createdAt: string;
};

export type AdminOrderRowDto = OrderSummaryDto & {
  contactEmail: string;
  shippingName: string;
};

export type OrderItemDto = {
  id: string;
  productId: string;
  name: string;
  image: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type OrderHistoryDto = {
  status: OrderStatus;
  note: string | null;
  createdAt: string;
};

export type OrderDetailDto = OrderSummaryDto & {
  contactEmail: string;
  subtotalCents: number;
  shippingFeeCents: number;
  discountCents: number;
  shipping: { name: string; phone: string; address: string };
  notes: string | null;
  /** Shipment (D16); null until shipped, and for orders shipped before tracking existed. */
  courier: Courier | null;
  trackingNumber: string | null;
  shippedAt: string | null;
  items: OrderItemDto[];
  history: OrderHistoryDto[];
  /** True when the viewer (owner) may cancel it themselves right now. */
  customerCanCancel: boolean;
  /** True when the viewer (owner, or a guest who proved order number + email) may confirm receipt now (D17). */
  customerCanConfirmReceipt: boolean;
  /** When a shipped order is marked delivered automatically (ISO), else null (D17). */
  autoDeliverAt: string | null;
  /** Admin-only flag set by getOrderDetail when the viewer is an admin. */
  viewerIsAdmin: boolean;
};

/**
 * Public tracking view, reachable with the order number alone. Order numbers
 * are sequential, so this carries no contact or shipping details.
 */
export type OrderTrackingDto = Pick<
  OrderDetailDto,
  | "orderNumber"
  | "status"
  | "paymentStatus"
  | "paymentMethod"
  | "totalCents"
  | "itemCount"
  | "createdAt"
  | "subtotalCents"
  | "shippingFeeCents"
  | "discountCents"
  | "courier"
  | "trackingNumber"
  | "shippedAt"
  | "items"
  | "history"
>;

export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

export type OrderStats = {
  countsByStatus: Record<OrderStatus, number>;
  totalOrders: number;
  /** Sum of total_amount of paid, non-cancelled orders. */
  revenueCents: number;
  /** Created since 00:00 Asia/Manila today. */
  ordersToday: number;
  /** Created since 00:00 Asia/Manila Monday of the current week. */
  ordersThisWeek: number;
};

export type PlaceOrderResult = {
  orderId: string;
  orderNumber: string;
  totalCents: number;
  paymentMethod: PaymentMethod;
};

/** What reconcileMayaPayment decided for an order. */
export type MayaReconcileOutcome =
  | "paid"
  | "already_paid"
  | "amount_mismatch"
  /** Order was already paid; Maya holds extra successful payments and a refund note was added. */
  | "duplicate_payment"
  /** Checkout-first flow: paid, but items sold out meanwhile; order recorded as cancelled + paid (refund). */
  | "sold_out"
  /** Checkout-first flow: a second paid checkout for an attempt that already has an order (refund note added). */
  | "duplicate_checkout"
  /** Checkout-first flow: paid, but metadata missing/forged/inconsistent; nothing was written. */
  | "invalid"
  | "open"
  | "failed"
  | "expired"
  /** Not a Maya order, no checkout yet, provider off, or the order moved on meanwhile. */
  | "ignored"
  /** Payment status is already settled (paid/refunded/...); Maya was not asked. */
  | "settled";

/** Result of the Maya return-path sync (state always comes from Maya, never the browser). */
export type SyncPaymentResult = {
  /** The order holding this payment (the reference itself unless it was a duplicate checkout). */
  orderId: string;
  outcome: MayaReconcileOutcome;
  changed: boolean;
  /** False until the paid checkout has been turned into an order; statuses are then null. */
  exists: boolean;
  paymentStatus: PaymentStatus | null;
  orderStatus: OrderStatus | null;
};

/**
 * Maya creates NO order at this point (it is created after payment is confirmed),
 * so checkout returns only where to pay.
 */
export type PlaceOrderActionResult = { redirectUrl: string };

export type CancelOrderResult = {
  orderId: string;
  status: "cancelled";
  /** False when the order was already cancelled (idempotent no-op). */
  changed: boolean;
  /** True only when this call restored stock (once per order). */
  stockRestored: boolean;
};

/** Current trusted data for one cart line (read-only; ORD-13 still applies at checkout). */
export type QuoteLine = {
  productId: string;
  name: string;
  image: string | null;
  slug: string;
  unitPriceCents: number;
  stock: number;
};

/** Active products among the requested ids; inactive/missing ones are absent. */
export type CartQuote = { lines: QuoteLine[] };

export type ResumePaymentResult = { url: string };

export type ConfirmReceiptResult = {
  orderId: string;
  status: "delivered";
  /** False when the order was already delivered (idempotent no-op). */
  changed: boolean;
};

export type AutoCompleteResult = {
  /** Orders this run moved to delivered. */
  delivered: number;
  /** Candidates that no longer qualified when locked (changed concurrently, no ship time). */
  skipped: number;
  /** Candidates not attempted because the time budget ran out (left for the next run). Present only when > 0. */
  remaining?: number;
};
