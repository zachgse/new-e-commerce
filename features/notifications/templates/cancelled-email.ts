import {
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

export function renderCancelledEmail(
  order: EmailOrder,
  ctx: EmailContext,
  reason?: string,
): RenderedEmail {
  const subject = `Your order ${order.orderNumber} was cancelled`;
  const link = orderLink(order, ctx);
  const button = order.isGuest ? "Find your order" : "View your order";
  const cleanReason = reason?.trim() || null;
  const refund = order.wasPaid
    ? "Your refund is being processed. It will go to your original payment method, and you don't need to do anything."
    : null;
  const details: Array<[string, string]> = [["Order", order.orderNumber]];
  if (cleanReason) details.push(["Reason", cleanReason]);

  const body = [
    heading("Order cancelled"),
    paragraph(`Hi ${order.shippingName}, your order has been cancelled.`),
    detailsHtml(details),
    refund ? `<div style="height:12px;line-height:12px;">&nbsp;</div>${paragraph(refund)}` : "",
    sectionTitle("Items"),
    itemsHtml(order, ctx, true),
    `<div style="height:12px;line-height:12px;">&nbsp;</div>`,
    summaryHtml(order),
    buttonHtml(button, link),
  ].join("\n");

  const html = shellHtml({
    title: subject,
    preheader: `Order ${order.orderNumber} was cancelled.${refund ? " Your refund is being processed." : ""}`,
    ctx,
    body,
    footer: footerText(ctx),
  });
  const text = [
    `${ctx.storeName}: ORDER CANCELLED`,
    "",
    `Hi ${order.shippingName}, your order has been cancelled.`,
    "",
    ...details.map(([k, v]) => `${k}: ${v}`),
    ...(refund ? ["", refund] : []),
    "",
    "ITEMS",
    itemsText(order),
    "",
    summaryText(order),
    ...(link ? ["", `${button}: ${link}`] : []),
    "",
    footerText(ctx),
  ].join("\n");
  return { subject, html, text };
}
