import {
  addressHtml,
  addressText,
  buttonHtml,
  detailsHtml,
  footerText,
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

export function renderShippedEmail(order: EmailOrder, ctx: EmailContext): RenderedEmail {
  const subject = `Your order ${order.orderNumber} has shipped`;
  const link = orderLink(order, ctx);
  const button = order.isGuest ? "Find your order" : "Track your order";
  const details: Array<[string, string]> = [["Order", order.orderNumber]];
  if (order.courierLabel) details.push(["Courier", order.courierLabel]);
  if (order.trackingNumber) details.push(["Tracking number", order.trackingNumber]);

  const body = [
    heading("Your order is on its way"),
    paragraph(`Hi ${order.shippingName}, your order has been handed to the courier.`),
    detailsHtml(details),
    sectionTitle("Items"),
    itemsHtml(order, ctx, true),
    `<div style="height:12px;line-height:12px;">&nbsp;</div>`,
    summaryHtml(order),
    sectionTitle("Shipping to"),
    addressHtml(order),
    buttonHtml(button, link),
  ].join("\n");

  const html = shellHtml({
    title: subject,
    preheader: `Order ${order.orderNumber} has shipped.`,
    ctx,
    body,
    footer: footerText(ctx),
  });
  const text = [
    `${ctx.storeName}: YOUR ORDER HAS SHIPPED`,
    "",
    `Hi ${order.shippingName}, your order has been handed to the courier.`,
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
    ...(link ? ["", `${button}: ${link}`] : []),
    "",
    footerText(ctx),
  ].join("\n");
  return { subject, html, text };
}
