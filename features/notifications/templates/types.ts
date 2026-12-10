/** Plain data the templates render. Built from stored order rows (snapshots, stored totals). */
export type EmailOrderItem = {
  name: string;
  /** Snapshot image: a `/media/...` path, an absolute URL, or null. */
  image: string | null;
  unitCents: number;
  quantity: number;
  lineCents: number;
};

export type EmailOrder = {
  id: string;
  orderNumber: string;
  /** Guests (anonymous sessions) cannot sign in to view the order, so they get the lookup link. */
  isGuest: boolean;
  createdAt: Date;
  paymentMethodLabel: string;
  paymentStatusLabel: string;
  /** Payment was received (paid / partially refunded). */
  wasPaid: boolean;
  subtotalCents: number;
  shippingFeeCents: number;
  discountCents: number;
  totalCents: number;
  shippingName: string;
  shippingPhone: string;
  shippingAddress: string;
  courierLabel: string | null;
  trackingNumber: string | null;
  items: EmailOrderItem[];
};

export type EmailContext = {
  /** Absolute site origin without a trailing slash, e.g. https://shop.example.com. May be empty. */
  appUrl: string;
  storeName: string;
};

export type RenderedEmail = { subject: string; html: string; text: string };
