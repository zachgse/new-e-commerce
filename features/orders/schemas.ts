// Shared zod schemas for orders: used by the checkout form (client) and by the
// server actions/services (one schema per input, AUTH-05/ORD-13). Pure module.
// Client-sent prices are never part of these schemas (ORD-13).
import { z } from "zod";
import {
  COURIERS,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
} from "@/lib/domain/constants";

export const MAX_LINE_QUANTITY = 99;
export const MAX_ORDER_LINES = 50;

const PHONE_RE = /^[0-9+()\-\s.]{7,30}$/;

export const shippingSchema = z.object({
  name: z.string().trim().min(2, "Enter the recipient's name.").max(200, "Name is too long."),
  phone: z
    .string()
    .trim()
    .regex(PHONE_RE, "Enter a valid phone number (7-30 digits, + - ( ) allowed)."),
  address: z
    .string()
    .trim()
    .min(8, "Enter the full delivery address.")
    .max(500, "Address is too long."),
});

/**
 * Shipping as the checkout form collects it (D19): the barangay (PSGC code) plus the
 * specific address. The server resolves the code and composes the full address that
 * `shippingSchema` / `orders.shipping_address` hold, so the composed text stays <= 500.
 */
export const checkoutShippingSchema = z.object({
  name: shippingSchema.shape.name,
  phone: shippingSchema.shape.phone,
  barangayCode: z
    .string("Choose your barangay.")
    .trim()
    .regex(/^\d{10}$/, "Choose your barangay."),
  address: z
    .string("Enter your house/unit number and street.")
    .trim()
    .min(3, "Enter your house/unit number and street.")
    .max(300, "Specific address is too long (300 characters at most)."),
});

export const contactEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(255, "Email is too long.")
  .pipe(z.email("Enter a valid email address."));

/** Contact + shipping step of the checkout form. */
export const checkoutDetailsSchema = z.object({
  contactEmail: contactEmailSchema,
  shipping: checkoutShippingSchema,
  notes: z
    .string()
    .trim()
    .max(500, "Notes must be 500 characters or fewer.")
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type CheckoutDetails = z.input<typeof checkoutDetailsSchema>;

const orderLineSchema = z.object({
  productId: z.uuid("Invalid product."),
  quantity: z
    .number("Quantity must be a number.")
    .int("Quantity must be a whole number.")
    .min(1, "Quantity must be at least 1.")
    .max(MAX_LINE_QUANTITY, `You can order at most ${MAX_LINE_QUANTITY} of one item.`),
});

const orderFields = {
  items: z
    .array(orderLineSchema)
    .min(1, "Your cart is empty.")
    .max(MAX_ORDER_LINES, `An order can have at most ${MAX_ORDER_LINES} items.`),
  contactEmail: contactEmailSchema,
  notes: z
    .string()
    .trim()
    .max(500, "Notes must be 500 characters or fewer.")
    .optional()
    .transform((v) => (v ? v : undefined)),
  // COD was removed for new orders (2026-12-10, D4); Maya is the only checkout method.
  paymentMethod: z.literal("maya", "Online payment with Maya is the only available payment method."),
  idempotencyKey: z.uuid("Invalid checkout attempt id."),
};

/** Merge duplicate product lines; the merged quantity must stay in range. */
function mergeOrderLines<T extends { items: { productId: string; quantity: number }[] }>(
  v: T,
  ctx: z.core.$RefinementCtx,
): T {
  const merged = new Map<string, number>();
  for (const line of v.items) {
    merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.quantity);
  }
  const items = [...merged].map(([productId, quantity]) => ({ productId, quantity }));
  for (const line of items) {
    if (line.quantity > MAX_LINE_QUANTITY) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: `You can order at most ${MAX_LINE_QUANTITY} of one item.`,
      });
      return z.NEVER;
    }
  }
  return { ...v, items };
}

/** Service-level input: shipping holds the composed full address. */
export const createOrderSchema = z
  .object({ ...orderFields, shipping: shippingSchema })
  .transform(mergeOrderLines);

/** What the checkout form posts: shipping has a barangay code + the specific address (D19). */
export const placeOrderSchema = z
  .object({ ...orderFields, shipping: checkoutShippingSchema })
  .transform(mergeOrderLines);
export type PlaceOrderInput = z.input<typeof placeOrderSchema>;

export type CreateOrderInput = z.input<typeof createOrderSchema>;
export type ParsedCreateOrder = z.output<typeof createOrderSchema>;

export const orderIdSchema = z.object({ orderId: z.uuid("Invalid order.") });

export const resumePaymentSchema = orderIdSchema;

export const cancelOrderSchema = z.object({
  orderId: z.uuid("Invalid order."),
  reason: z.string().trim().max(300, "Reason is too long.").optional(),
});
export type CancelOrderInput = z.input<typeof cancelOrderSchema>;

/** Admin cancel: also carries the state the admin saw so a stale screen is rejected. */
export const adminCancelOrderSchema = cancelOrderSchema.extend({
  expectedStatus: z.enum(ORDER_STATUSES).optional(),
  expectedPaymentStatus: z.enum(PAYMENT_STATUSES).optional(),
});
export type AdminCancelOrderInput = z.input<typeof adminCancelOrderSchema>;

/** Courier tracking number: trimmed, uppercased, 6-30 letters/digits/hyphens (D16). */
export const trackingNumberSchema = z
  .string("Enter the J&T tracking number.")
  .trim()
  .toUpperCase()
  .min(6, "Tracking number must be at least 6 characters.")
  .max(30, "Tracking number must be 30 characters or fewer.")
  .regex(/^[A-Z0-9-]+$/, "Use only letters, numbers and hyphens.");

export const shipmentSchema = z.object({
  courier: z.enum(COURIERS, "Choose a courier."),
  trackingNumber: trackingNumberSchema,
});
export type ShipmentInput = z.input<typeof shipmentSchema>;
export type ParsedShipment = z.output<typeof shipmentSchema>;

export const updateOrderStatusSchema = z
  .object({
    orderId: z.uuid("Invalid order."),
    status: z.enum(ORDER_STATUSES),
    note: z.string().trim().max(300, "Note is too long.").optional(),
    /** Status the caller saw; the server rejects the change if the order moved on. */
    expectedStatus: z.enum(ORDER_STATUSES).optional(),
    /** Required when shipping, rejected otherwise (D16). */
    shipment: shipmentSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === "shipped" && !v.shipment) {
      ctx.addIssue({
        code: "custom",
        path: ["shipment", "trackingNumber"],
        message: "Enter the J&T tracking number.",
      });
    } else if (v.status !== "shipped" && v.shipment) {
      ctx.addIssue({
        code: "custom",
        path: ["shipment", "trackingNumber"],
        message: "Tracking details can only be set when shipping an order.",
      });
    }
  });
export type UpdateOrderStatusInput = z.input<typeof updateOrderStatusSchema>;

export const updatePaymentStatusSchema = z.object({
  orderId: z.uuid("Invalid order."),
  paymentStatus: z.enum(PAYMENT_STATUSES),
});
export type UpdatePaymentStatusInput = z.input<typeof updatePaymentStatusSchema>;

const orderNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(3, "Enter your order number.")
  .max(50, "Order number is too long.");

export const guestLookupSchema = z.object({
  orderNumber: orderNumberSchema,
  email: contactEmailSchema,
});
export type GuestLookupInput = z.input<typeof guestLookupSchema>;

/** Public tracking by order number alone (status only, no contact details). */
export const trackOrderSchema = z.object({ orderNumber: orderNumberSchema });
export type TrackOrderInput = z.input<typeof trackOrderSchema>;

/** Admin order list filters (URL params -> typed). */
export const adminOrderQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(10_000).catch(1).default(1),
});
export type AdminOrderQuery = z.input<typeof adminOrderQuerySchema>;

/**
 * Per-line stock errors come back in `fieldErrors` keyed `items.<productId>`.
 * The value is machine readable: "unavailable" (inactive/archived/missing) or
 * "stock:<n>" (only n left). The checkout UI turns these into messages and
 * lowers the line's max quantity.
 */
export const ITEM_ERROR_PREFIX = "items.";

export type ItemError = { kind: "unavailable" } | { kind: "stock"; available: number };

export function parseItemError(value: string): ItemError | null {
  if (value === "unavailable") return { kind: "unavailable" };
  const m = /^stock:(\d+)$/.exec(value);
  return m ? { kind: "stock", available: Number(m[1]) } : null;
}

/** Live price/stock check for the checkout review step (no client prices). */
export const quoteCartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.uuid("Invalid product."),
        quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
      }),
    )
    .min(1)
    .max(MAX_ORDER_LINES),
});
export type QuoteCartInput = z.input<typeof quoteCartSchema>;
