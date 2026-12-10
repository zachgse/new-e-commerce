import {
  addressHtml,
  addressText,
  buttonHtml,
  detailsHtml,
  footerText,
  formatManilaDate,
  heading,
  itemsHtml,
  itemsText,
  orderLink,
  paragraph,
  sectionTitle,
  shellHtml,
  summaryHtml,
  summaryText,
} from "./shared";
import type { EmailContext, EmailOrder, RenderedEmail } from "./types";

/** "Order placed / paid" email and final invoice in one. `paidAt` is the date shown. */
export function renderInvoiceEmail(
  order: EmailOrder,
  ctx: EmailContext,
  paidAt: Date,
): RenderedEmail {
  const subject = `Invoice for order ${order.orderNumber}: payment received`;
  const link = orderLink(order, ctx);
  const button = order.isGuest ? "Find your order" : "View your order";
  const details: Array<[string, string]> = [
    ["Invoice", order.orderNumber],
    ["Date paid", formatManilaDate(paidAt)],
    ["Payment method", order.paymentMethodLabel],
    ["Payment status", order.paymentStatusLabel],
  ];

  const body = [
    heading("Invoice"),
    paragraph(`Hi ${order.shippingName}, thank you for your order. We received your payment.`),
    detailsHtml(details),
    sectionTitle("Items"),
    itemsHtml(order, ctx),
    `<div style="height:12px;line-height:12px;">&nbsp;</div>`,
    summaryHtml(order),
    sectionTitle("Shipping to"),
    addressHtml(order),
    buttonHtml(button, link),
    order.isGuest && link
      ? paragraph("To find your order, enter your order number and this email address.")
      : "",
  ].join("\n");

  const html = shellHtml({
    title: subject,
    preheader: `Payment received for order ${order.orderNumber}.`,
    ctx,
    body,
    footer: footerText(ctx),
  });

  const text = [
    `${ctx.storeName}: INVOICE`,
    "",
    `Hi ${order.shippingName}, thank you for your order. We received your payment.`,
    "",
    ...details.map(([k, v]) => `${k}: ${v}`),
    "",
    "ITEMS",
    itemsText(order),
    "",
    summaryText(order),
    "",
    "SHIPPING TO",
    addressText(order),
    ...(link
      ? [
          "",
          `${button}: ${link}`,
          ...(order.isGuest ? ["Enter your order number and this email address to find it."] : []),
        ]
      : []),
    "",
    footerText(ctx),
  ].join("\n");

  return { subject, html, text };
}
