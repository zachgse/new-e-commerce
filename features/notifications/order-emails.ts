import "server-only";
import type { Database } from "@/lib/db/client";
import { toCents } from "@/lib/domain/money";
import { getEmailSender } from "@/lib/email";
import { getEnv } from "@/lib/env";
import {
  COURIER_LABEL,
  PAYMENT_METHOD_LABEL,
  PAYMENT_STATUS_LABEL,
} from "@/features/orders/labels";
import { loadOrderForEmail, type OrderForEmail } from "./repository";
import { renderCancelledEmail } from "./templates/cancelled-email";
import { renderInvoiceEmail } from "./templates/invoice-email";
import { renderShippedEmail } from "./templates/shipped-email";
import type { EmailContext, EmailOrder, RenderedEmail } from "./templates/types";

export type OrderEmailEvent = {
  kind: "paid" | "shipped" | "cancelled";
  orderId: string;
  reason?: string;
};

const STORE_NAME = "Pasabuy";

function lookup<T extends string>(map: Record<T, string>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key as T] : null;
}

function toEmailOrder({ order, items, isGuest }: OrderForEmail): EmailOrder {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    isGuest,
    createdAt: order.createdAt,
    paymentMethodLabel: lookup(PAYMENT_METHOD_LABEL, order.paymentMethod) ?? order.paymentMethod,
    paymentStatusLabel: lookup(PAYMENT_STATUS_LABEL, order.paymentStatus) ?? order.paymentStatus,
    wasPaid: order.paymentStatus === "paid" || order.paymentStatus === "partially_refunded",
    subtotalCents: toCents(order.subtotal),
    shippingFeeCents: toCents(order.shippingFee),
    discountCents: toCents(order.discountAmount),
    totalCents: toCents(order.totalAmount),
    shippingName: order.shippingName,
    shippingPhone: order.shippingPhone,
    shippingAddress: order.shippingAddress,
    courierLabel: order.courier ? (lookup(COURIER_LABEL, order.courier) ?? order.courier) : null,
    trackingNumber: order.trackingNumber,
    items: items.map((i) => ({
      name: i.productName,
      image: i.productImage,
      unitCents: toCents(i.unitPrice),
      quantity: i.quantity,
      lineCents: toCents(i.lineTotal),
    })),
  };
}

function render(event: OrderEmailEvent, order: EmailOrder, ctx: EmailContext): RenderedEmail {
  switch (event.kind) {
    case "paid":
      return renderInvoiceEmail(order, ctx, new Date());
    case "shipped":
      return renderShippedEmail(order, ctx);
    case "cancelled":
      return renderCancelledEmail(order, ctx, event.reason);
  }
}

/**
 * Send the customer email for an order event to the order's contact email.
 * Call AFTER the transaction that caused the event has committed, and only when
 * the transition actually happened. Never throws: a failed or disabled email
 * must not affect the caller. Logs neither the address nor the body.
 */
export async function notifyOrderEvent(db: Database, event: OrderEmailEvent): Promise<void> {
  try {
    const sender = getEmailSender();
    if (!sender) return;
    const loaded = await loadOrderForEmail(db, event.orderId);
    if (!loaded) return;
    const env = getEnv();
    const ctx: EmailContext = {
      appUrl: (env.NEXT_PUBLIC_APP_URL ?? env.BETTER_AUTH_URL).replace(/\/+$/, ""),
      storeName: STORE_NAME,
    };
    const message = render(event, toEmailOrder(loaded), ctx);
    await sender.send({ to: loaded.order.contactEmail, ...message });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "unknown error";
    console.error("[email] could not send order email", {
      kind: event.kind,
      orderId: event.orderId,
      reason,
    });
  }
}
