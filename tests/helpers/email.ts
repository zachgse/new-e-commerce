import type { EmailContext, EmailOrder } from "@/features/notifications/templates/types";

export const EMAIL_CTX: EmailContext = { appUrl: "https://shop.example.com", storeName: "Pasabuy" };

/** A paid, registered-customer order with two item rows; override any field. */
export function emailOrder(over: Partial<EmailOrder> = {}): EmailOrder {
  return {
    id: "4f1c2b7e-0000-4000-8000-000000000001",
    orderNumber: "PB-000123",
    isGuest: false,
    createdAt: new Date("2026-12-01T02:00:00Z"),
    paymentMethodLabel: "Maya",
    paymentStatusLabel: "Paid",
    wasPaid: true,
    subtotalCents: 15000,
    shippingFeeCents: 5000,
    discountCents: 0,
    totalCents: 20000,
    shippingName: "Juan Dela Cruz",
    shippingPhone: "0917 123 4567",
    shippingAddress: "123 Rizal Street, Manila",
    courierLabel: null,
    trackingNumber: null,
    items: [
      { name: "Gadget Pro", image: "/media/gadget.jpg", unitCents: 5000, quantity: 2, lineCents: 10000 },
      { name: "Cable", image: null, unitCents: 5000, quantity: 1, lineCents: 5000 },
    ],
    ...over,
  };
}
