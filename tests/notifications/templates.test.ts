// D18: the three customer emails are pure renderers over stored order values.
import { describe, expect, it } from "vitest";
import { renderInvoiceEmail } from "@/features/notifications/templates/invoice-email";
import { renderShippedEmail } from "@/features/notifications/templates/shipped-email";
import { renderCancelledEmail } from "@/features/notifications/templates/cancelled-email";
import { absoluteImageUrl } from "@/features/notifications/templates/shared";
import { EMAIL_CTX, emailOrder } from "../helpers/email";

const PAID_AT = new Date("2026-12-02T03:04:00Z");
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("invoice email (D18 paid event)", () => {
  it("has one row per item with snapshot name, quantity, unit price and line total", () => {
    const { html, text } = renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT);
    expect(count(html, "Qty: ")).toBe(2);
    expect(html).toContain("Gadget Pro");
    expect(html).toContain("Cable");
    expect(html).toContain("Qty: 2");
    expect(html).toContain("Qty: 1");
    expect(html).toMatch(/50\.00/);
    expect(html).toMatch(/100\.00/);
    expect(text).toMatch(/- Gadget Pro\n\s+2 x .*50\.00 = .*100\.00/);
    expect(text).toMatch(/- Cable\n\s+1 x .*50\.00 = .*50\.00/);
  });

  it("summary shows Subtotal (N items), paid shipping, and Total from stored values", () => {
    const { html, text } = renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT);
    expect(html).toContain("Subtotal (3 items)");
    expect(html).toMatch(/150\.00/);
    expect(html).toMatch(/200\.00/);
    expect(html).not.toContain(">Free<");
    expect(text).toContain("Subtotal (3 items):");
    expect(text).toMatch(/Shipping: .*50\.00/);
    expect(text).toMatch(/Total: .*200\.00/);
  });

  it("shows Free shipping when the fee is zero and a singular '1 item' label", () => {
    const o = emailOrder({
      shippingFeeCents: 0,
      subtotalCents: 5000,
      totalCents: 5000,
      items: [{ name: "Cable", image: null, unitCents: 5000, quantity: 1, lineCents: 5000 }],
    });
    const { html, text } = renderInvoiceEmail(o, EMAIL_CTX, PAID_AT);
    expect(html).toContain("Subtotal (1 item)");
    expect(html).toContain(">Free<");
    expect(text).toContain("Shipping: Free");
  });

  it("uses the stored totals, not values recomputed from the item rows", () => {
    const o = emailOrder({ totalCents: 12345 });
    const { html, text } = renderInvoiceEmail(o, EMAIL_CTX, PAID_AT);
    expect(html).toContain("123.45");
    expect(text).toContain("123.45");
  });

  it("shows a discount row only when there is a discount", () => {
    expect(renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT).text).not.toContain("Discount");
    const d = renderInvoiceEmail(emailOrder({ discountCents: 1000 }), EMAIL_CTX, PAID_AT);
    expect(d.text).toMatch(/Discount: -.*10\.00/);
    expect(d.html).toContain("Discount");
  });

  it("subject carries the order number; html and text mention payment method/status", () => {
    const r = renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT);
    expect(r.subject).toContain("PB-000123");
    expect(r.html).toContain("Maya");
    expect(r.text).toContain("Payment method: Maya");
    expect(r.text).toContain("Payment status: Paid");
  });

  it("has a non-empty plain-text alternative with the order link", () => {
    const { text } = renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT);
    expect(text.length).toBeGreaterThan(50);
    expect(text).not.toContain("<");
    expect(text).toContain("https://shop.example.com/orders/4f1c2b7e-0000-4000-8000-000000000001");
  });

  it("registered customer links to the order page; guest links to the lookup page", () => {
    const reg = renderInvoiceEmail(emailOrder(), EMAIL_CTX, PAID_AT);
    expect(reg.html).toContain('href="https://shop.example.com/orders/4f1c2b7e-0000-4000-8000-000000000001"');
    expect(reg.html).toContain("View your order");
    const guest = renderInvoiceEmail(emailOrder({ isGuest: true }), EMAIL_CTX, PAID_AT);
    expect(guest.html).toContain('href="https://shop.example.com/orders/lookup"');
    expect(guest.html).not.toContain("/orders/4f1c2b7e");
    expect(guest.html).toContain("Find your order");
    expect(guest.text).toContain("https://shop.example.com/orders/lookup");
  });

  it("omits the button when there is no app URL", () => {
    const r = renderInvoiceEmail(emailOrder(), { ...EMAIL_CTX, appUrl: "" }, PAID_AT);
    expect(r.html).not.toContain("<a ");
    expect(r.text).not.toContain("View your order:");
  });

  it("turns /media image paths absolute and drops non-http(s) / protocol-relative images", () => {
    const mk = (image: string | null) =>
      renderInvoiceEmail(
        emailOrder({ items: [{ name: "X", image, unitCents: 100, quantity: 1, lineCents: 100 }] }),
        EMAIL_CTX,
        PAID_AT,
      ).html;
    expect(mk("/media/a b.jpg")).toContain('src="https://shop.example.com/media/a b.jpg"');
    expect(mk("https://cdn.example.com/p.png")).toContain('src="https://cdn.example.com/p.png"');
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example.com/x.png", "ftp://x/y.png", "relative/x.png", "   ", null]) {
      expect(mk(bad), String(bad)).not.toContain("<img");
    }
  });
});

describe("absoluteImageUrl", () => {
  it("resolves, keeps and drops as documented", () => {
    expect(absoluteImageUrl("/media/x.jpg", "https://a.test")).toBe("https://a.test/media/x.jpg");
    expect(absoluteImageUrl("http://b.test/x.jpg", "https://a.test")).toBe("http://b.test/x.jpg");
    expect(absoluteImageUrl("/media/x.jpg", "")).toBeNull();
    expect(absoluteImageUrl("javascript:alert(1)", "https://a.test")).toBeNull();
    expect(absoluteImageUrl(null, "https://a.test")).toBeNull();
  });
});

describe("HTML escaping of hostile values", () => {
  const evil = '<script>alert("x")</script>';
  const hostile = emailOrder({
    shippingName: evil,
    shippingAddress: `${evil}\n<img src=x onerror=alert(1)>`,
    shippingPhone: "<b>1</b>",
    trackingNumber: evil,
    courierLabel: evil,
    items: [{ name: evil, image: 'https://x.test/a.png"onerror="alert(1)', unitCents: 100, quantity: 1, lineCents: 100 }],
  });

  it.each([
    ["invoice", () => renderInvoiceEmail(hostile, EMAIL_CTX, PAID_AT)],
    ["shipped", () => renderShippedEmail(hostile, EMAIL_CTX)],
    ["cancelled", () => renderCancelledEmail(hostile, EMAIL_CTX, evil)],
  ])("%s email contains no raw markup from names, addresses, reasons", (_n, render) => {
    const { html } = render();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>1</b>");
    expect(html).not.toContain('"onerror="');
    expect(html).toContain("&lt;script&gt;");
  });

  it("cancel reason is escaped in html but kept verbatim in plain text", () => {
    const r = renderCancelledEmail(emailOrder(), EMAIL_CTX, "<script>x</script>");
    expect(r.html).not.toContain("<script>x");
    expect(r.html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(r.text).toContain("Reason: <script>x</script>");
  });

  it("a hostile order link base cannot inject an href attribute", () => {
    const r = renderInvoiceEmail(emailOrder(), { ...EMAIL_CTX, appUrl: 'https://a.test/"><script>1</script>' }, PAID_AT);
    expect(r.html).not.toContain("<script>1");
  });

  it("a javascript: app URL yields no link", () => {
    const r = renderInvoiceEmail(emailOrder(), { ...EMAIL_CTX, appUrl: "javascript:alert(1)" }, PAID_AT);
    expect(r.html).not.toContain("<a ");
  });
});

describe("shipped email (D18 shipped event)", () => {
  it("contains courier and tracking number in html and text", () => {
    const o = emailOrder({ courierLabel: "J&T Express", trackingNumber: "JT1234567890" });
    const r = renderShippedEmail(o, EMAIL_CTX);
    expect(r.subject).toContain("PB-000123");
    expect(r.html).toContain("J&amp;T Express");
    expect(r.html).toContain("JT1234567890");
    expect(r.text).toContain("Courier: J&T Express");
    expect(r.text).toContain("Tracking number: JT1234567890");
    expect(r.html).toContain("Track your order");
  });

  it("guest gets the lookup link", () => {
    const r = renderShippedEmail(emailOrder({ isGuest: true, trackingNumber: "JT1234567890" }), EMAIL_CTX);
    expect(r.html).toContain("/orders/lookup");
    expect(r.text).toContain("/orders/lookup");
  });
});

describe("cancelled email (D18 cancelled event)", () => {
  it("includes the reason and a refund line when the order was paid", () => {
    const r = renderCancelledEmail(emailOrder({ wasPaid: true }), EMAIL_CTX, "Some items sold out.");
    expect(r.html).toContain("Some items sold out.");
    expect(r.text).toContain("Reason: Some items sold out.");
    expect(r.html).toMatch(/refund/i);
    expect(r.text).toMatch(/refund/i);
  });

  it("paid cancellation says the refund is being processed in html, text and preheader", () => {
    const r = renderCancelledEmail(emailOrder({ wasPaid: true }), EMAIL_CTX);
    expect(r.html).toContain("Your refund is being processed.");
    expect(r.text).toContain("Your refund is being processed.");
    const pre = /<div[^>]*display:\s*none[^>]*>([\s\S]*?)<\/div>/i.exec(r.html);
    expect(pre?.[1] ?? r.html).toContain("was cancelled. Your refund is being processed.");
  });

  it("unpaid cancellation mentions no refund anywhere", () => {
    const r = renderCancelledEmail(emailOrder({ wasPaid: false }), EMAIL_CTX);
    expect(r.html + r.text + r.subject).not.toMatch(/refund/i);
  });

  it("has no refund line when the order was not paid", () => {
    const r = renderCancelledEmail(emailOrder({ wasPaid: false, paymentStatusLabel: "Unpaid" }), EMAIL_CTX, "Changed mind");
    expect(r.html).not.toMatch(/refund/i);
    expect(r.text).not.toMatch(/refund/i);
    expect(r.html).toContain("Changed mind");
  });

  it("omits the reason row when no (or a blank) reason is given", () => {
    expect(renderCancelledEmail(emailOrder(), EMAIL_CTX).text).not.toContain("Reason:");
    expect(renderCancelledEmail(emailOrder(), EMAIL_CTX, "   ").text).not.toContain("Reason:");
  });

  it("has a subject with the order number and a plain-text alternative", () => {
    const r = renderCancelledEmail(emailOrder(), EMAIL_CTX, "x");
    expect(r.subject).toContain("PB-000123");
    expect(r.text.length).toBeGreaterThan(50);
  });
});
