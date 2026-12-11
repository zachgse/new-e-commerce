// D18: notifyOrderEvent loads the order, renders, sends to contact_email, and never throws.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { orderItems } from "@/lib/db/schema";
import { insertOrder, insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb } from "../helpers/orders";

const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  envThrows: false,
  sender: null as null | { send: ReturnType<typeof vi.fn> },
}));
vi.mock("@/lib/env", () => ({
  getEnv: () => {
    if (h.envThrows) throw new Error("Invalid environment configuration: BETTER_AUTH_URL: Required");
    return h.env;
  },
}));
vi.mock("@/lib/email", () => ({ getEmailSender: () => h.sender }));

import { notifyOrderEvent } from "@/features/notifications/order-emails";

let db: TestDb;
let close: () => Promise<void>;
const EMAIL = "secret.customer@example.com";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
  h.env = { BETTER_AUTH_URL: "http://localhost:3000/", NEXT_PUBLIC_APP_URL: undefined };
  h.envThrows = false;
  h.sender = { send: vi.fn(async () => {}) };
});
afterEach(() => vi.restoreAllMocks());

async function seed(over: Parameters<typeof insertOrder>[2] = {}, userOver: Parameters<typeof insertUser>[1] = {}) {
  const user = await insertUser(db, userOver);
  const product = await insertProduct(db, { name: "Live Name" });
  const order = await insertOrder(db, user.id, {
    contactEmail: EMAIL,
    paymentMethod: "maya",
    paymentStatus: "paid",
    subtotal: "150.00",
    shippingFee: "50.00",
    totalAmount: "200.00",
    ...over,
  });
  await db.insert(orderItems).values([
    { orderId: order.id, productId: product.id, productName: "Snapshot Name", productImage: "/media/s.jpg", unitPrice: "50.00", quantity: 3, lineTotal: "150.00" },
  ]);
  return order;
}

describe("notifyOrderEvent", () => {
  it("sends the invoice to contact_email using stored snapshots and totals", async () => {
    const o = await seed();
    await notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id });
    expect(h.sender!.send).toHaveBeenCalledTimes(1);
    const msg = h.sender!.send.mock.calls[0][0];
    expect(msg.to).toBe(EMAIL);
    expect(msg.subject).toContain(o.orderNumber);
    expect(msg.html).toContain("Snapshot Name");
    expect(msg.html).not.toContain("Live Name");
    expect(msg.html).toContain("Subtotal (3 items)");
    expect(msg.html).toContain("200.00");
    expect(msg.text.length).toBeGreaterThan(0);
  });

  it("uses a registered customer link and strips the trailing slash from the app URL", async () => {
    const o = await seed();
    await notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id });
    expect(h.sender!.send.mock.calls[0][0].html).toContain(`href="http://localhost:3000/orders/${o.id}"`);
  });

  it("prefers NEXT_PUBLIC_APP_URL over BETTER_AUTH_URL", async () => {
    h.env.NEXT_PUBLIC_APP_URL = "https://shop.example.com";
    const o = await seed();
    await notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id });
    expect(h.sender!.send.mock.calls[0][0].html).toContain("https://shop.example.com/orders/");
  });

  it("an anonymous (guest) owner gets the lookup link", async () => {
    const o = await seed({}, { isAnonymous: true });
    await notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id });
    expect(h.sender!.send.mock.calls[0][0].html).toContain("/orders/lookup");
  });

  it("shipped email carries courier label and tracking number", async () => {
    const o = await seed({ status: "shipped", courier: "jnt_express", trackingNumber: "JT1234567890" });
    await notifyOrderEvent(asDb(db), { kind: "shipped", orderId: o.id });
    const msg = h.sender!.send.mock.calls[0][0];
    expect(msg.text).toContain("JT1234567890");
    expect(msg.text).toMatch(/Courier: \S/);
  });

  it("cancelled email: refund line only for a paid order, reason passed through", async () => {
    const paid = await seed({ status: "cancelled" });
    const unpaid = await seed({ status: "cancelled", paymentStatus: "unpaid" });
    await notifyOrderEvent(asDb(db), { kind: "cancelled", orderId: paid.id, reason: "Out of stock" });
    await notifyOrderEvent(asDb(db), { kind: "cancelled", orderId: unpaid.id, reason: "Changed mind" });
    const [a, b] = h.sender!.send.mock.calls.map((c) => c[0]);
    expect(a.text).toMatch(/refund/i);
    expect(a.text).toContain("Out of stock");
    expect(b.text).not.toMatch(/refund/i);
    expect(b.text).toContain("Changed mind");
  });

  it("is a silent no-op when emails are disabled (no sender)", async () => {
    h.sender = null;
    const o = await seed();
    await expect(notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id })).resolves.toBeUndefined();
  });

  it("does not throw and sends nothing when the order does not exist", async () => {
    await expect(
      notifyOrderEvent(asDb(db), { kind: "paid", orderId: "99999999-9999-4999-8999-999999999999" }),
    ).resolves.toBeUndefined();
    expect(h.sender!.send).not.toHaveBeenCalled();
  });

  it("does not throw when the sender throws; logs without the address", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    h.sender!.send.mockRejectedValue(new Error("Gmail SMTP send failed (code ECONNECTION)"));
    const o = await seed();
    await expect(notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id })).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain("Snapshot Name");
    expect(logged).toContain("ECONNECTION");
  });

  it("does not throw when the env is invalid", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    h.envThrows = true;
    const o = await seed();
    await expect(notifyOrderEvent(asDb(db), { kind: "paid", orderId: o.id })).resolves.toBeUndefined();
    expect(h.sender!.send).not.toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain(EMAIL);
  });

  it("does not throw on a malformed order id (db error) and a non-Error rejection", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyOrderEvent(asDb(db), { kind: "paid", orderId: "not-a-uuid" })).resolves.toBeUndefined();
    h.sender!.send.mockRejectedValue("boom");
    const o = await seed();
    await expect(notifyOrderEvent(asDb(db), { kind: "shipped", orderId: o.id })).resolves.toBeUndefined();
    expect(JSON.stringify(err.mock.calls)).not.toContain(EMAIL);
  });

  it("does not throw when the db itself rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { select: () => { throw new Error("db down"); } } as never;
    await expect(notifyOrderEvent(broken, { kind: "paid", orderId: "x" })).resolves.toBeUndefined();
  });
});
