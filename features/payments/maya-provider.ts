import "server-only";
import { z } from "zod";
import { fromCents } from "@/lib/domain/money";
import { getEnv } from "@/lib/env";
import { mapMayaPayments } from "./maya-state";
import {
  PAYMENT_CURRENCY,
  type CheckoutDetails,
  type CheckoutOrder,
  type CheckoutSession,
  type PaymentLookup,
  type PaymentProvider,
  type PaymentState,
} from "./types";

// Maya Checkout (PayMaya, PH) over plain fetch; no SDK. Currency is fixed to PHP.
// Create checkout uses the PUBLIC key; reading payments uses the SECRET key.
// Maya has no API to cancel an unpaid checkout and webhooks are not signed, so
// payment state is only ever trusted after fetching it from Maya (see
// reconcileMayaPayment in the order service).

const REQUEST_TIMEOUT_MS = 10_000;

/** Maya is optional at runtime (D4): enabled iff both keys are set. */
export function isMayaEnabled(): boolean {
  const env = getEnv();
  return Boolean(env.MAYA_PUBLIC_KEY && env.MAYA_SECRET_KEY);
}

function appUrl(): string {
  return (getEnv().NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

function authHeader(key: string): string {
  // Basic auth with the key as username and an empty password.
  return `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
}

/** Decimal pesos as a JSON number, derived exactly from integer cents. */
const pesos = (cents: number): number => Number(fromCents(cents));

class MayaHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function mayaFetch(
  path: string,
  key: string,
  init: { method: "GET" | "POST"; body?: unknown },
): Promise<unknown> {
  const base = getEnv().MAYA_API_BASE_URL.replace(/\/+$/, "");
  const res = await fetch(`${base}${path}`, {
    method: init.method,
    headers: {
      Authorization: authHeader(key),
      Accept: "application/json",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    // Log detail server-side only; callers surface a generic message.
    throw new MayaHttpError(res.status, `Maya ${init.method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Maya ${init.method} ${path} returned invalid JSON`);
  }
}

function requireKeys(): { publicKey: string; secretKey: string } {
  const { MAYA_PUBLIC_KEY: publicKey, MAYA_SECRET_KEY: secretKey } = getEnv();
  if (!publicKey || !secretKey) throw new Error("Maya is not configured");
  return { publicKey, secretKey };
}

const createResponseSchema = z.object({ checkoutId: z.string().min(1), redirectUrl: z.url({ protocol: /^https$/ }) });

const checkoutSchema = z.object({
  id: z.string().min(1),
  requestReferenceNumber: z.string().optional(),
  metadata: z.unknown().optional(),
  createdAt: z.string().optional(),
});

const paymentSchema = z.object({
  id: z.string().optional(),
  isPaid: z.boolean().optional(),
  status: z.string(),
  amount: z.coerce.number().optional(),
  currency: z.string().optional(),
  requestReferenceNumber: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

/** Payments for a reference number. 404 means "no payment yet", same as an empty list. */
async function fetchPaymentsByReference(reference: string) {
  const { secretKey } = requireKeys();
  let json: unknown;
  try {
    json = await mayaFetch(`/payments/v1/payment-rrns/${encodeURIComponent(reference)}`, secretKey, {
      method: "GET",
    });
  } catch (err) {
    if (err instanceof MayaHttpError && err.status === 404) return [];
    throw err;
  }
  if (json === null || json === undefined) return [];
  const parsed = z.array(paymentSchema).safeParse(Array.isArray(json) ? json : [json]);
  if (!parsed.success) throw new Error("Maya returned an unexpected payments payload");
  return parsed.data;
}

export const mayaProvider: PaymentProvider = {
  name: "maya",

  async createCheckoutSession(order: CheckoutOrder): Promise<CheckoutSession> {
    const { publicKey } = requireKeys();
    const base = appUrl();
    const paths = order.redirectPaths ?? {
      success: `/checkout/success?order=${order.id}`,
      failure: `/orders/${order.id}`,
      cancel: `/orders/${order.id}`,
    };

    // Shipping is sent as an item so the item totals sum exactly to totalAmount.
    // All math is in integer cents; conversion to pesos happens only at the edge.
    const lines = order.items.map((i) => ({
      name: i.name.slice(0, 255),
      quantity: String(i.quantity),
      amount: { value: pesos(i.unitPriceCents) },
      totalAmount: { value: pesos(i.unitPriceCents * i.quantity) },
    }));
    if (order.shippingFeeCents > 0) {
      lines.push({
        name: "Shipping",
        quantity: "1",
        amount: { value: pesos(order.shippingFeeCents) },
        totalAmount: { value: pesos(order.shippingFeeCents) },
      });
    }
    const totalCents =
      order.items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0) + order.shippingFeeCents;

    const json = await mayaFetch("/checkout/v1/checkouts", publicKey, {
      method: "POST",
      body: {
        totalAmount: { value: pesos(totalCents), currency: PAYMENT_CURRENCY },
        items: lines,
        buyer: { contact: { email: order.contactEmail } },
        redirectUrl: {
          success: `${base}${paths.success}`,
          failure: `${base}${paths.failure}`,
          cancel: `${base}${paths.cancel}`,
        },
        requestReferenceNumber: order.id,
        ...(order.metadata ? { metadata: order.metadata } : {}),
      },
    });
    const parsed = createResponseSchema.safeParse(json);
    if (!parsed.success) throw new Error("Maya did not return a checkout URL");
    return { checkoutId: parsed.data.checkoutId, url: parsed.data.redirectUrl };
  },

  async getPaymentState(order: PaymentLookup): Promise<PaymentState> {
    const payments = await fetchPaymentsByReference(order.id);
    const ctx = { orderCreatedAt: order.createdAt, now: new Date() };
    const state = mapMayaPayments(payments, ctx);
    if (state.status !== "paid") return state;
    // The paid payment's id is the checkout id; reuse the mapper's own "is paid" rule.
    const paid = payments.find((p) => mapMayaPayments([p], ctx).status === "paid");
    const paidPayments = payments.flatMap((p) => {
      const one = mapMayaPayments([p], ctx);
      return one.status === "paid" && p.id
        ? [{ id: p.id, amountCents: one.amountCents, currency: one.currency }]
        : [];
    });
    return { ...state, paymentId: paid?.id, paidPayments };
  },

  async getCheckout(checkoutId: string): Promise<CheckoutDetails | null> {
    const { secretKey } = requireKeys();
    let json: unknown;
    try {
      json = await mayaFetch(`/checkout/v1/checkouts/${encodeURIComponent(checkoutId)}`, secretKey, {
        method: "GET",
      });
    } catch (err) {
      if (err instanceof MayaHttpError && err.status === 404) return null;
      throw err;
    }
    const parsed = checkoutSchema.safeParse(json);
    if (!parsed.success) throw new Error("Maya returned an unexpected checkout payload");
    const created = parsed.data.createdAt ? new Date(parsed.data.createdAt) : null;
    return {
      checkoutId: parsed.data.id,
      referenceNumber: parsed.data.requestReferenceNumber ?? null,
      metadata: parsed.data.metadata ?? null,
      createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
    };
  },

  async getPaymentReference(paymentId: string): Promise<string | null> {
    const { secretKey } = requireKeys();
    try {
      const json = await mayaFetch(`/payments/v1/payments/${encodeURIComponent(paymentId)}`, secretKey, {
        method: "GET",
      });
      const parsed = paymentSchema.safeParse(json);
      return parsed.success ? (parsed.data.requestReferenceNumber ?? null) : null;
    } catch (err) {
      if (err instanceof MayaHttpError && err.status === 404) return null;
      throw err;
    }
  },
};
