import "server-only";
import { UUID_RE } from "@/lib/utils/uuid";
import type { Database } from "@/lib/db/client";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import type { Order } from "@/lib/db/schema";
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  ORDER_STATUSES,
  type Courier,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from "@/lib/domain/constants";
import { toCents } from "@/lib/domain/money";
import { autoDeliverAt } from "../auto-deliver";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  adminOrderQuerySchema,
  guestLookupSchema,
  quoteCartSchema,
  trackOrderSchema,
  type AdminOrderQuery,
  type QuoteCartInput,
  type GuestLookupInput,
  type TrackOrderInput,
} from "../schemas";
import type {
  AdminOrderRowDto,
  CartQuote,
  OrderDetailDto,
  OrderStats,
  OrderSummaryDto,
  OrderTrackingDto,
  Paginated,
} from "../types";
import {
  findOrderByNumber,
  findOrderByNumberAndEmail,
  getActiveProductsByIds,
  getHistoryForOrder,
  getItemsForOrder,
  getOrderById,
  getOrderStatsRow,
  getShipTime,
  listOrdersAdmin,
  listOrdersByUser,
  type OrderListRow,
} from "../repositories/order-repository";

export const ORDERS_PAGE_SIZE = 10;
export const ADMIN_ORDERS_PAGE_SIZE = 20;


export type OrderViewer = { id: string; role: "admin" | "customer" };

function toSummary(r: OrderListRow): OrderSummaryDto {
  return {
    id: r.id,
    orderNumber: r.orderNumber,
    status: r.status as OrderStatus,
    paymentStatus: r.paymentStatus as PaymentStatus,
    paymentMethod: r.paymentMethod as PaymentMethod,
    totalCents: toCents(r.totalAmount),
    itemCount: r.itemCount,
    createdAt: r.createdAt.toISOString(),
  };
}

function paginate<T>(items: T[], total: number, page: number, pageSize: number): Paginated<T> {
  return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

const clampPage = (p: number) => (Number.isFinite(p) && p >= 1 ? Math.floor(p) : 1);

export async function listOrdersForUser(
  db: Database,
  userId: string,
  page = 1,
): Promise<Paginated<OrderSummaryDto>> {
  const p = clampPage(page);
  const { rows, total } = await listOrdersByUser(db, userId, ORDERS_PAGE_SIZE, (p - 1) * ORDERS_PAGE_SIZE);
  return paginate(rows.map(toSummary), total, p, ORDERS_PAGE_SIZE);
}

/** When a shipped order will be auto-delivered (D17); null for any other status or unknown ship time. */
async function autoDeliverIso(db: Database, order: Order): Promise<string | null> {
  if (order.status !== "shipped") return null;
  const shippedAt = await getShipTime(db, order);
  return shippedAt ? autoDeliverAt(shippedAt).toISOString() : null;
}

async function buildDetail(
  db: Database,
  order: Order,
  flags: { customerCanCancel: boolean; customerCanConfirmReceipt: boolean; viewerIsAdmin: boolean },
): Promise<OrderDetailDto> {
  const [items, history] = await Promise.all([
    getItemsForOrder(db, order.id),
    getHistoryForOrder(db, order.id),
  ]);
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status as OrderStatus,
    paymentStatus: order.paymentStatus as PaymentStatus,
    paymentMethod: order.paymentMethod as PaymentMethod,
    totalCents: toCents(order.totalAmount),
    itemCount: items.reduce((n, i) => n + i.quantity, 0),
    createdAt: order.createdAt.toISOString(),
    contactEmail: order.contactEmail,
    subtotalCents: toCents(order.subtotal),
    shippingFeeCents: toCents(order.shippingFee),
    discountCents: toCents(order.discountAmount),
    shipping: {
      name: order.shippingName,
      phone: order.shippingPhone,
      address: order.shippingAddress,
    },
    notes: order.notes,
    courier: order.courier as Courier | null,
    trackingNumber: order.trackingNumber,
    shippedAt: order.shippedAt ? order.shippedAt.toISOString() : null,
    items: items.map((i) => ({
      id: i.id,
      productId: i.productId,
      name: i.productName,
      image: i.productImage,
      unitPriceCents: toCents(i.unitPrice),
      quantity: i.quantity,
      lineTotalCents: toCents(i.lineTotal),
    })),
    history: history.map((h) => ({
      status: h.status as OrderStatus,
      note: h.note,
      createdAt: h.createdAt.toISOString(),
    })),
    ...flags,
    autoDeliverAt: await autoDeliverIso(db, order),
  };
}

/** Owner or admin only. Anyone else gets NotFound (never reveals existence, AUTH-04). */
export async function getOrderDetail(
  db: Database,
  viewer: OrderViewer,
  orderId: string,
): Promise<OrderDetailDto> {
  if (!UUID_RE.test(orderId)) throw new NotFoundError();
  const order = await getOrderById(db, orderId);
  const isAdmin = viewer.role === "admin";
  if (!order || (!isAdmin && order.userId !== viewer.id)) throw new NotFoundError();
  return buildDetail(db, order, {
    customerCanCancel:
      order.userId === viewer.id &&
      CUSTOMER_CANCELLABLE_STATUSES.includes(order.status as OrderStatus),
    customerCanConfirmReceipt: order.userId === viewer.id && order.status === "shipped",
    viewerIsAdmin: isAdmin,
  });
}

/** Guest lookup: order number AND contact email must match (D11). Generic not-found. */
export async function lookupGuestOrder(
  db: Database,
  input: GuestLookupInput,
): Promise<OrderDetailDto> {
  const parsed = guestLookupSchema.safeParse(input);
  if (!parsed.success) throw new NotFoundError("We could not find an order with those details.");
  const order = await findOrderByNumberAndEmail(db, parsed.data.orderNumber, parsed.data.email);
  if (!order) throw new NotFoundError("We could not find an order with those details.");
  return buildDetail(db, order, {
    customerCanCancel: false,
    customerCanConfirmReceipt: order.status === "shipped",
    viewerIsAdmin: false,
  });
}

/**
 * Public tracking by order number alone. Order numbers are guessable, so the
 * result is an explicit whitelist: no email, name, phone, address, or notes.
 */
export async function trackOrderByNumber(
  db: Database,
  input: TrackOrderInput,
): Promise<OrderTrackingDto> {
  const parsed = trackOrderSchema.safeParse(input);
  if (!parsed.success) throw new NotFoundError("We could not find an order with that number.");
  const order = await findOrderByNumber(db, parsed.data.orderNumber);
  if (!order) throw new NotFoundError("We could not find an order with that number.");
  const d = await buildDetail(db, order, {
    customerCanCancel: false,
    customerCanConfirmReceipt: false,
    viewerIsAdmin: false,
  });
  return {
    orderNumber: d.orderNumber,
    status: d.status,
    paymentStatus: d.paymentStatus,
    paymentMethod: d.paymentMethod,
    totalCents: d.totalCents,
    itemCount: d.itemCount,
    createdAt: d.createdAt,
    subtotalCents: d.subtotalCents,
    shippingFeeCents: d.shippingFeeCents,
    discountCents: d.discountCents,
    courier: d.courier,
    trackingNumber: d.trackingNumber,
    shippedAt: d.shippedAt,
    items: d.items,
    history: d.history,
  };
}

/** Current price/stock of active products for the checkout review (display only). */
export async function quoteCart(db: Database, rawInput: QuoteCartInput): Promise<CartQuote> {
  const { items } = quoteCartSchema.parse(rawInput);
  const rows = await getActiveProductsByIds(db, [...new Set(items.map((i) => i.productId))]);
  return {
    lines: rows.map((p) => ({
      productId: p.id,
      name: p.name,
      image: p.image,
      slug: p.slug,
      unitPriceCents: toCents(p.amount),
      stock: p.stock,
    })),
  };
}

/**
 * The order a customer may still pay online ("Pay now"): owner only, Maya,
 * pending, unpaid, with a stored checkout URL. Anything else is NotFound
 * (not the owner) or Conflict (no longer payable).
 */
export async function getPayableMayaOrder(
  db: Database,
  userId: string,
  orderId: string,
): Promise<{ orderId: string; url: string }> {
  if (!UUID_RE.test(orderId)) throw new NotFoundError();
  const order = await getOrderById(db, orderId);
  if (!order || order.userId !== userId) throw new NotFoundError();
  if (
    order.paymentMethod !== "maya" ||
    order.status !== "pending" ||
    order.paymentStatus !== "unpaid" ||
    !order.mayaCheckoutId ||
    !order.mayaCheckoutUrl
  ) {
    throw new ConflictError("This order can no longer be paid online.");
  }
  return { orderId: order.id, url: order.mayaCheckoutUrl };
}

// -------------------------------------------------------------------- admin

export async function listOrders(
  db: Database,
  admin: OrderViewer & { status?: string },
  rawQuery: AdminOrderQuery = {},
): Promise<Paginated<AdminOrderRowDto>> {
  assertAdminActor(admin);
  const q = adminOrderQuerySchema.parse(rawQuery);
  const { rows, total } = await listOrdersAdmin(
    db,
    {
      status: q.status,
      paymentStatus: q.paymentStatus,
      q: q.q || undefined,
      from: q.from,
      to: q.to,
    },
    ADMIN_ORDERS_PAGE_SIZE,
    (q.page - 1) * ADMIN_ORDERS_PAGE_SIZE,
  );
  return paginate(
    rows.map((r) => ({ ...toSummary(r), contactEmail: r.contactEmail, shippingName: r.shippingName })),
    total,
    q.page,
    ADMIN_ORDERS_PAGE_SIZE,
  );
}

/** Filters for the admin assistant's order lookup (read-only; one page, no paging). */
export type OrderLookupFilters = {
  orderNumber?: string;
  /** Matches order number, contact email or shipping name. */
  q?: string;
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  paymentMethod?: PaymentMethod;
  /** Inclusive Asia/Manila days, YYYY-MM-DD. */
  from?: string;
  to?: string;
};

/** Newest-first order lookup, capped at 50 rows. Admin only. */
export async function lookupOrdersAdmin(
  db: Database,
  admin: OrderViewer & { status?: string },
  filters: OrderLookupFilters,
  limit = 20,
): Promise<{ items: AdminOrderRowDto[]; total: number }> {
  assertAdminActor(admin);
  const n = Math.min(50, Math.max(1, Math.floor(limit)));
  const { rows, total } = await listOrdersAdmin(db, filters, n, 0);
  return {
    items: rows.map((r) => ({ ...toSummary(r), contactEmail: r.contactEmail, shippingName: r.shippingName })),
    total,
  };
}

export async function getOrderStats(
  db: Database,
  admin: OrderViewer & { status?: string },
): Promise<OrderStats> {
  assertAdminActor(admin);
  const row = await getOrderStatsRow(db);
  const countsByStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<
    OrderStatus,
    number
  >;
  for (const r of row.byStatus) countsByStatus[r.status as OrderStatus] = r.n;
  return {
    countsByStatus,
    totalOrders: Object.values(countsByStatus).reduce((a, b) => a + b, 0),
    revenueCents: toCents(row.revenue),
    ordersToday: row.today,
    ordersThisWeek: row.week,
  };
}
