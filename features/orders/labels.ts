// Display labels/tones for order and payment statuses. Pure (client + server).
import type { OrderStatus, PaymentMethod, PaymentStatus } from "@/lib/domain/constants";

export type StatusTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  pending: "Pending",
  processing: "Processing",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export const ORDER_STATUS_TONE: Record<OrderStatus, StatusTone> = {
  pending: "warning",
  processing: "info",
  shipped: "brand",
  delivered: "success",
  cancelled: "danger",
};

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  failed: "Payment failed",
  refunded: "Refunded",
  partially_refunded: "Partially refunded",
};

export const PAYMENT_STATUS_TONE: Record<PaymentStatus, StatusTone> = {
  unpaid: "neutral",
  paid: "success",
  failed: "danger",
  refunded: "info",
  partially_refunded: "info",
};

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cod: "Cash on delivery",
  maya: "Maya (card / e-wallet)",
};
