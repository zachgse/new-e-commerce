// Maya provider over a stubbed global fetch (ORD-11, ORD-13, D4): auth keys, exact
// decimal-peso amounts, request reference = order id, and 404/empty = no payments.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: {
    MAYA_PUBLIC_KEY: "pk-test-public" as string | undefined,
    MAYA_SECRET_KEY: "sk-test-secret" as string | undefined,
    MAYA_API_BASE_URL: "https://pg-sandbox.paymaya.com/",
    NEXT_PUBLIC_APP_URL: "https://shop.example/" as string | undefined,
  },
}));
vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));

import { isMayaEnabled, mayaProvider } from "@/features/payments/maya-provider";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const basic = (key: string) => `Basic ${Buffer.from(`${key}:`).toString("base64")}`;

type Call = { url: string; init: RequestInit };
let calls: Call[];
let respond: (url: string, init: RequestInit) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  calls = [];
  h.env.MAYA_PUBLIC_KEY = "pk-test-public";
  h.env.MAYA_SECRET_KEY = "sk-test-secret";
  respond = () => json({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond(url, init);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const order = (over: Record<string, unknown> = {}) => ({
  id: ORDER_ID,
  orderNumber: "PB-1",
  contactEmail: "juan@example.com",
  shippingFeeCents: 5000,
  items: [
    { name: "Chips", image: null, unitPriceCents: 1999, quantity: 3 },
    { name: "Soda", image: null, unitPriceCents: 3550, quantity: 2 },
  ],
  ...over,
});

describe("isMayaEnabled", () => {
  it("is enabled only when both keys are set", () => {
    expect(isMayaEnabled()).toBe(true);
    h.env.MAYA_SECRET_KEY = undefined;
    expect(isMayaEnabled()).toBe(false);
    h.env.MAYA_SECRET_KEY = "sk";
    h.env.MAYA_PUBLIC_KEY = undefined;
    expect(isMayaEnabled()).toBe(false);
  });
});

describe("createCheckoutSession", () => {
  beforeEach(() => {
    respond = () => json({ checkoutId: "co_123", redirectUrl: "https://pay.example/co_123" });
  });

  it("POSTs to /checkout/v1/checkouts with the PUBLIC key as Basic auth and returns id + url", async () => {
    const r = await mayaProvider.createCheckoutSession(order());
    expect(r).toEqual({ checkoutId: "co_123", url: "https://pay.example/co_123" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://pg-sandbox.paymaya.com/checkout/v1/checkouts"); // trailing slash trimmed
    expect(calls[0].init.method).toBe("POST");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(basic("pk-test-public"));
    expect(headers.Authorization).not.toBe(basic("sk-test-secret"));
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("sets requestReferenceNumber to the order id and return URLs from the app URL", async () => {
    await mayaProvider.createCheckoutSession(order());
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.requestReferenceNumber).toBe(ORDER_ID);
    expect(body.buyer).toEqual({ contact: { email: "juan@example.com" } });
    expect(body.redirectUrl).toEqual({
      success: `https://shop.example/checkout/success?order=${ORDER_ID}`,
      failure: `https://shop.example/orders/${ORDER_ID}`,
      cancel: `https://shop.example/orders/${ORDER_ID}`,
    });
  });

  it("sends decimal pesos, adds shipping as an item, and item totals sum exactly to totalAmount", async () => {
    await mayaProvider.createCheckoutSession(order());
    const body = JSON.parse(calls[0].init.body as string);
    // 3 x 19.99 + 2 x 35.50 + 50.00 shipping = 59.97 + 71.00 + 50.00 = 180.97
    expect(body.totalAmount).toEqual({ value: 180.97, currency: "PHP" });
    expect(body.items).toEqual([
      { name: "Chips", quantity: "3", amount: { value: 19.99 }, totalAmount: { value: 59.97 } },
      { name: "Soda", quantity: "2", amount: { value: 35.5 }, totalAmount: { value: 71 } },
      { name: "Shipping", quantity: "1", amount: { value: 50 }, totalAmount: { value: 50 } },
    ]);
    const cents = (v: number) => Math.round(v * 100);
    const sum = body.items.reduce((s: number, i: { totalAmount: { value: number } }) => s + cents(i.totalAmount.value), 0);
    expect(sum).toBe(cents(body.totalAmount.value));
  });

  it("omits the shipping item when the fee is zero", async () => {
    await mayaProvider.createCheckoutSession(order({ shippingFeeCents: 0 }));
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.items).toHaveLength(2);
    expect(body.items.map((i: { name: string }) => i.name)).not.toContain("Shipping");
    expect(body.totalAmount.value).toBe(130.97);
  });

  it("totals stay exact for float-hostile prices", async () => {
    await mayaProvider.createCheckoutSession(
      order({
        shippingFeeCents: 0,
        items: [{ name: "X", image: null, unitPriceCents: 29, quantity: 3 }],
      }),
    );
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.items[0].totalAmount.value).toBe(0.87);
    expect(body.totalAmount.value).toBe(0.87);
  });

  it("truncates item names to 255 chars", async () => {
    await mayaProvider.createCheckoutSession(
      order({ items: [{ name: "n".repeat(400), image: null, unitPriceCents: 100, quantity: 1 }] }),
    );
    expect(JSON.parse(calls[0].init.body as string).items[0].name).toHaveLength(255);
  });

  it("falls back to localhost when no app URL is configured", async () => {
    h.env.NEXT_PUBLIC_APP_URL = undefined;
    try {
      await mayaProvider.createCheckoutSession(order());
      expect(JSON.parse(calls[0].init.body as string).redirectUrl.success).toBe(
        `http://localhost:3000/checkout/success?order=${ORDER_ID}`,
      );
    } finally {
      h.env.NEXT_PUBLIC_APP_URL = "https://shop.example/";
    }
  });

  it("throws on an HTTP error (generic message, no key leak)", async () => {
    respond = () => new Response("bad key", { status: 401 });
    const err = await mayaProvider.createCheckoutSession(order()).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain("pk-test-public");
  });

  it.each([
    ["no redirectUrl", { checkoutId: "co_1" }],
    ["invalid redirectUrl", { checkoutId: "co_1", redirectUrl: "not a url" }],
    ["non-https redirectUrl", { checkoutId: "co_1", redirectUrl: "http://pay.example/x" }],
    ["javascript redirectUrl", { checkoutId: "co_1", redirectUrl: "javascript:alert(1)" }],
    ["empty checkoutId", { checkoutId: "", redirectUrl: "https://pay.example/x" }],
  ])("rejects a malformed response (%s)", async (_n, body) => {
    respond = () => json(body);
    await expect(mayaProvider.createCheckoutSession(order())).rejects.toThrow(/checkout URL/);
  });

  it("rejects non-JSON responses", async () => {
    respond = () => new Response("<html>", { status: 200 });
    await expect(mayaProvider.createCheckoutSession(order())).rejects.toThrow(/invalid JSON/);
  });

  it("refuses to run without keys", async () => {
    h.env.MAYA_PUBLIC_KEY = undefined;
    await expect(mayaProvider.createCheckoutSession(order())).rejects.toThrow(/not configured/);
    expect(calls).toHaveLength(0);
  });
});

describe("getPaymentState", () => {
  const lookup = (createdAt = new Date()) => ({ id: ORDER_ID, createdAt });

  it("GETs /payments/v1/payment-rrns/{orderId} with the SECRET key", async () => {
    respond = () => json([{ id: "p1", status: "PAYMENT_SUCCESS", isPaid: true, amount: 180.97, currency: "PHP" }]);
    const state = await mayaProvider.getPaymentState(lookup());
    expect(state).toEqual({ status: "paid", amountCents: 18097, currency: "PHP", paidCount: 1, paymentId: "p1", paidPayments: [{ id: "p1", amountCents: 18097, currency: "PHP" }] });
    expect(calls[0].url).toBe(`https://pg-sandbox.paymaya.com/payments/v1/payment-rrns/${ORDER_ID}`);
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(basic("sk-test-secret"));
    expect(calls[0].init.body).toBeUndefined();
  });

  it("coerces a string amount to a number", async () => {
    respond = () => json([{ id: "p1", status: "PAYMENT_SUCCESS", amount: "100.50", currency: "PHP" }]);
    expect(await mayaProvider.getPaymentState(lookup())).toMatchObject({ status: "paid", amountCents: 10050 });
  });

  it("accepts a single object as well as an array", async () => {
    respond = () => json({ id: "p1", status: "PAYMENT_FAILED" });
    expect(await mayaProvider.getPaymentState(lookup())).toEqual({ status: "failed" });
  });

  it("a 404 means no payment yet: open inside the window, expired past it", async () => {
    respond = () => new Response("not found", { status: 404 });
    expect(await mayaProvider.getPaymentState(lookup(new Date()))).toEqual({ status: "open" });
    expect(await mayaProvider.getPaymentState(lookup(new Date(Date.now() - 3 * 60 * 60 * 1000)))).toEqual({
      status: "expired",
    });
  });

  it("an empty array means no payments", async () => {
    respond = () => json([]);
    expect(await mayaProvider.getPaymentState(lookup(new Date()))).toEqual({ status: "open" });
    expect(await mayaProvider.getPaymentState(lookup(new Date(Date.now() - 3 * 60 * 60 * 1000)))).toEqual({
      status: "expired",
    });
  });

  it("an empty body means no payments", async () => {
    respond = () => new Response("", { status: 200 });
    expect(await mayaProvider.getPaymentState(lookup(new Date()))).toEqual({ status: "open" });
  });

  it.each([401, 500, 503])("an HTTP %i error throws (never silently 'open' or 'expired')", async (status) => {
    respond = () => new Response("x", { status });
    await expect(mayaProvider.getPaymentState(lookup())).rejects.toThrow();
  });

  it("an unexpected payload shape throws", async () => {
    respond = () => json([{ nope: true }]);
    await expect(mayaProvider.getPaymentState(lookup())).rejects.toThrow(/unexpected payments payload/);
  });

  it("a network failure propagates", async () => {
    respond = () => {
      throw new Error("ECONNRESET");
    };
    await expect(mayaProvider.getPaymentState(lookup())).rejects.toThrow(/ECONNRESET/);
  });

  it("refuses to run without the secret key", async () => {
    h.env.MAYA_SECRET_KEY = undefined;
    await expect(mayaProvider.getPaymentState(lookup())).rejects.toThrow(/not configured/);
    expect(calls).toHaveLength(0);
  });
});

describe("getPaymentReference", () => {
  it("returns the requestReferenceNumber of the payment, fetched with the SECRET key", async () => {
    respond = () => json({ id: "pay_1", status: "PAYMENT_SUCCESS", requestReferenceNumber: ORDER_ID });
    expect(await mayaProvider.getPaymentReference("pay_1")).toBe(ORDER_ID);
    expect(calls[0].url).toBe("https://pg-sandbox.paymaya.com/payments/v1/payments/pay_1");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(basic("sk-test-secret"));
  });

  it("encodes the payment id in the URL path", async () => {
    respond = () => json({ id: "x", status: "S", requestReferenceNumber: ORDER_ID });
    await mayaProvider.getPaymentReference("../admin?x=1");
    expect(calls[0].url).toBe("https://pg-sandbox.paymaya.com/payments/v1/payments/..%2Fadmin%3Fx%3D1");
  });

  it("returns null on 404, when there is no reference, and on an unparseable body", async () => {
    respond = () => new Response("nf", { status: 404 });
    expect(await mayaProvider.getPaymentReference("pay_x")).toBeNull();
    respond = () => json({ id: "pay_1", status: "PAYMENT_SUCCESS" });
    expect(await mayaProvider.getPaymentReference("pay_1")).toBeNull();
    respond = () => json({ garbage: 1 });
    expect(await mayaProvider.getPaymentReference("pay_1")).toBeNull();
  });

  it("throws on a server error so the webhook can be retried", async () => {
    respond = () => new Response("x", { status: 500 });
    await expect(mayaProvider.getPaymentReference("pay_1")).rejects.toThrow();
  });
});
