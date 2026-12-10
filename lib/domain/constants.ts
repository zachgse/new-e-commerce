// Single source of truth for status/enum-like values (docs/decisions.md D4, D8).
// Pure module: shared by server and client code. Schema CHECKs reference these.

/**
 * The store's business time zone (decisions.md D14). Day boundaries for the
 * dashboard KPIs, the daily sales chart, the admin date filters and the admin
 * assistant reports all use it. Timestamps stay in UTC in the database.
 */
export const STORE_TIME_ZONE = "Asia/Manila";

export const ORDER_STATUSES = [
  "pending",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "failed",
  "refunded",
  "partially_refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ["cod", "maya"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Supported couriers for shipment tracking (labels live in features/orders/labels.ts). */
export const COURIERS = ["jnt_express"] as const;
export type Courier = (typeof COURIERS)[number];

export const PRODUCT_STATUSES = ["active", "inactive", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const CATEGORY_STATUSES = ["active", "inactive", "archived"] as const;
export type CategoryStatus = (typeof CATEGORY_STATUSES)[number];

export const USER_ROLES = ["admin", "customer"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ["active", "inactive"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** Write tools of the admin assistant (D14, AI-08). */
export const ADMIN_ASSISTANT_ACTION_KINDS = [
  "create_category",
  "update_category",
  "set_category_status",
  "create_product",
  "update_product",
  "set_product_status",
  "set_order_status",
  "cancel_orders",
  "set_cod_payment_status",
] as const;
export type AdminAssistantActionKind =
  (typeof ADMIN_ASSISTANT_ACTION_KINDS)[number];

/** proposed -> executing -> completed; proposed -> cancelled | expired. */
export const ADMIN_ASSISTANT_ACTION_STATUSES = [
  "proposed",
  "executing",
  "completed",
  "cancelled",
  "expired",
] as const;
export type AdminAssistantActionStatus =
  (typeof ADMIN_ASSISTANT_ACTION_STATUSES)[number];

/** Admin audit log (D15, AUDIT-01..06). */
export const ADMIN_AUDIT_ENTITY_TYPES = [
  "product",
  "category",
  "order",
  "user",
  "assistant_proposal",
] as const;
export type AdminAuditEntityType = (typeof ADMIN_AUDIT_ENTITY_TYPES)[number];

export const ADMIN_AUDIT_ACTIONS = [
  "product.create",
  "product.update",
  "product.status_change",
  "category.create",
  "category.update",
  "category.status_change",
  "order.status_change",
  "order.cancel",
  "order.payment_status_change",
  "user.role_change",
  "user.status_change",
  "assistant_proposal.confirm",
  "assistant_proposal.cancel",
] as const;
export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export const ADMIN_AUDIT_SOURCES = ["form", "assistant"] as const;
export type AdminAuditSource = (typeof ADMIN_AUDIT_SOURCES)[number];

/** Allowed order status transitions (decisions.md). */
export const ORDER_STATUS_TRANSITIONS: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  pending: ["processing", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_STATUS_TRANSITIONS[from].includes(to);
}

/** Statuses from which a customer may cancel their own order. */
export const CUSTOMER_CANCELLABLE_STATUSES: readonly OrderStatus[] = [
  "pending",
];
