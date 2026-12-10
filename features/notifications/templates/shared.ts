import { formatPHP } from "@/lib/utils/format";
import { STORE_TIME_ZONE } from "@/lib/domain/constants";
import type { EmailContext, EmailOrder, EmailOrderItem } from "./types";

// Colours from docs/design/UI.md and app/globals.css.
const BRAND = "#7f534b";
const BRAND_50 = "#faf5f3";
const INK = "#000000";
const MUTED = "#5c5c5c";
const LINE = "#e5e1df";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Keeps only http(s) URLs, so an interpolated href/src can never be javascript: etc. */
function safeUrl(url: string): string | null {
  return /^https?:\/\//i.test(url) ? url : null;
}

/** `/media/x.jpg` -> `<appUrl>/media/x.jpg`; absolute URLs are kept; anything else is dropped. */
export function absoluteImageUrl(image: string | null, appUrl: string): string | null {
  if (!image) return null;
  const src = image.trim();
  if (!src) return null;
  if (/^https?:\/\//i.test(src)) return src;
  if (src.startsWith("/") && !src.startsWith("//") && appUrl) return `${appUrl}${src}`;
  return null;
}

export function formatManilaDate(date: Date): string {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: STORE_TIME_ZONE,
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function orderLink(order: EmailOrder, ctx: EmailContext): string | null {
  if (!ctx.appUrl) return null;
  return order.isGuest ? `${ctx.appUrl}/orders/lookup` : `${ctx.appUrl}/orders/${order.id}`;
}

export const itemCount = (order: EmailOrder): number =>
  order.items.reduce((n, i) => n + i.quantity, 0);

const shippingText = (order: EmailOrder): string =>
  order.shippingFeeCents > 0 ? formatPHP(order.shippingFeeCents) : "Free";

// ------------------------------------------------------------------ html parts

function itemRow(item: EmailOrderItem, ctx: EmailContext, compact: boolean): string {
  const src = (() => {
    const abs = absoluteImageUrl(item.image, ctx.appUrl);
    return abs ? safeUrl(abs) : null;
  })();
  const size = compact ? 48 : 80;
  const thumb = src
    ? `<img src="${escapeHtml(src)}" alt="" width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px;object-fit:cover;border-radius:6px;border:0;">`
    : "";
  return `<tr>
<td style="padding:6px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:6px;"><tr>
<td width="${size + 24}" valign="top" style="padding:12px 0 12px 12px;"><div style="width:${size}px;height:${size}px;background:${BRAND_50};border-radius:6px;">${thumb}</div></td>
<td valign="top" style="padding:12px;font-family:${FONT};color:${INK};">
<div style="font-size:14px;font-weight:600;line-height:1.4;">${escapeHtml(item.name)}</div>
<div style="font-size:13px;color:${MUTED};padding-top:4px;">${escapeHtml(formatPHP(item.unitCents))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="padding-top:6px;"><tr>
<td style="font-family:${FONT};font-size:13px;color:${MUTED};">Qty: ${item.quantity}</td>
<td align="right" style="font-family:${FONT};font-size:14px;font-weight:600;color:${INK};">${escapeHtml(formatPHP(item.lineCents))}</td>
</tr></table>
</td></tr></table>
</td></tr>`;
}

export function itemsHtml(order: EmailOrder, ctx: EmailContext, compact = false): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${order.items
    .map((i) => itemRow(i, ctx, compact))
    .join("")}</table>`;
}

function summaryLine(label: string, value: string): string {
  return `<tr>
<td style="padding:4px 0;font-family:${FONT};font-size:14px;color:${MUTED};">${escapeHtml(label)}</td>
<td align="right" style="padding:4px 0;font-family:${FONT};font-size:14px;color:${INK};">${escapeHtml(value)}</td>
</tr>`;
}

/** Mirrors components/checkout/checkout-summary.tsx. */
export function summaryHtml(order: EmailOrder): string {
  const n = itemCount(order);
  const discount =
    order.discountCents > 0 ? summaryLine("Discount", `-${formatPHP(order.discountCents)}`) : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:6px;"><tr><td style="padding:16px;">
<div style="font-family:${FONT};font-size:16px;font-weight:600;color:${INK};padding-bottom:8px;">Order summary</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${summaryLine(`Subtotal (${n} ${n === 1 ? "item" : "items"})`, formatPHP(order.subtotalCents))}
${discount}
${summaryLine("Shipping", shippingText(order))}
<tr>
<td style="padding:12px 0 0;border-top:1px solid ${LINE};font-family:${FONT};font-size:16px;font-weight:600;color:${INK};">Total</td>
<td align="right" style="padding:12px 0 0;border-top:1px solid ${LINE};font-family:${FONT};font-size:16px;font-weight:600;color:${INK};">${escapeHtml(formatPHP(order.totalCents))}</td>
</tr>
</table>
</td></tr></table>`;
}

export function paragraph(text: string): string {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:1.6;color:${INK};">${escapeHtml(text)}</p>`;
}

export function heading(text: string): string {
  return `<h1 style="margin:0 0 8px;font-family:${FONT};font-size:22px;font-weight:700;color:${INK};">${escapeHtml(text)}</h1>`;
}

export function sectionTitle(text: string): string {
  return `<div style="font-family:${FONT};font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:${MUTED};padding:20px 0 6px;">${escapeHtml(text)}</div>`;
}

export function detailsHtml(rows: Array<[string, string]>): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows
    .map(
      ([k, v]) =>
        `<tr><td valign="top" width="150" style="padding:3px 0;font-family:${FONT};font-size:14px;color:${MUTED};">${escapeHtml(k)}</td><td valign="top" style="padding:3px 0;font-family:${FONT};font-size:14px;color:${INK};">${escapeHtml(v)}</td></tr>`,
    )
    .join("")}</table>`;
}

export function addressHtml(order: EmailOrder): string {
  const lines = [order.shippingName, order.shippingAddress, order.shippingPhone]
    .filter(Boolean)
    .map((l) => escapeHtml(l).replace(/\r?\n/g, "<br>"));
  return `<div style="font-family:${FONT};font-size:14px;line-height:1.6;color:${INK};">${lines.join("<br>")}</div>`;
}

export function buttonHtml(label: string, href: string | null): string {
  const url = href ? safeUrl(href) : null;
  if (!url) return "";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px;"><tr><td style="background:${BRAND};border-radius:6px;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(label)}</a></td></tr></table>`;
}

/** The common shell: brand header, white card, footer. */
export function shellHtml(args: {
  title: string;
  preheader: string;
  ctx: EmailContext;
  body: string;
  footer: string;
}): string {
  const { ctx } = args;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(args.title)}</title></head>
<body style="margin:0;padding:0;background:#f6f3f2;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(args.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f3f2;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:8px;">
<tr><td style="background:${BRAND};padding:20px 24px;border-radius:8px 8px 0 0;font-family:${FONT};font-size:20px;font-weight:700;color:#ffffff;">${escapeHtml(ctx.storeName)}</td></tr>
<tr><td style="padding:24px;">${args.body}</td></tr>
<tr><td style="padding:16px 24px 24px;border-top:1px solid ${LINE};font-family:${FONT};font-size:12px;line-height:1.5;color:${MUTED};">${escapeHtml(args.footer)}</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

// ------------------------------------------------------------------- text parts

export function itemsText(order: EmailOrder): string {
  return order.items
    .map(
      (i) =>
        `- ${i.name}\n  ${i.quantity} x ${formatPHP(i.unitCents)} = ${formatPHP(i.lineCents)}`,
    )
    .join("\n");
}

export function summaryText(order: EmailOrder): string {
  const n = itemCount(order);
  return [
    `Subtotal (${n} ${n === 1 ? "item" : "items"}): ${formatPHP(order.subtotalCents)}`,
    ...(order.discountCents > 0 ? [`Discount: -${formatPHP(order.discountCents)}`] : []),
    `Shipping: ${shippingText(order)}`,
    `Total: ${formatPHP(order.totalCents)}`,
  ].join("\n");
}

export function addressText(order: EmailOrder): string {
  return [order.shippingName, order.shippingAddress, order.shippingPhone].filter(Boolean).join("\n");
}

export const footerText = (ctx: EmailContext): string =>
  `You are receiving this email because you placed an order at ${ctx.storeName}. Please keep it for your records.`;
