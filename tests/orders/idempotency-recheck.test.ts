// createOrder idempotency (ORD, INV-04). LIMITATION: PGlite has one connection, so the
// "re-check after product locks" branch (a loser waiting on the winner's row lock) cannot
// be interleaved here. The sequential duplicate below exercises the first check; the real
// lock race is covered in tests/integration/concurrency.pg.test.ts (needs TEST_DATABASE_URL).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@/lib/db/testing";
import { createOrder } from "@/features/orders/services/order-service";
import { ValidationError } from "@/lib/errors";
import { insertProduct, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, counts, orderInput, rejection, stockOf } from "../helpers/orders";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  await truncateAll(db);
});

describe("createOrder duplicate submissions", () => {
  it("a retry after the last unit was taken returns the original order, not a stock error", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 1 });
    const key = randomUUID();
    const input = () => orderInput([{ productId: p.id, quantity: 1 }], { idempotencyKey: key });
    const a = await createOrder(asDb(db), u, input(), { shippingFeeCents: 0 });
    const b = await createOrder(asDb(db), u, input(), { shippingFeeCents: 0 });
    expect(b.orderId).toBe(a.orderId);
    expect(await stockOf(db, p.id)).toBe(0);
    expect((await counts(db)).orders).toBe(1);
  });

  it("the same key from a different user is a different checkout (no cross-user leak)", async () => {
    const u1 = await insertUser(db);
    const u2 = await insertUser(db);
    const p = await insertProduct(db, { stock: 5 });
    const key = randomUUID();
    const a = await createOrder(asDb(db), u1, orderInput([{ productId: p.id, quantity: 1 }], { idempotencyKey: key }), { shippingFeeCents: 0 });
    const b = await createOrder(asDb(db), u2, orderInput([{ productId: p.id, quantity: 1 }], { idempotencyKey: key }), { shippingFeeCents: 0 });
    expect(b.orderId).not.toBe(a.orderId);
    expect(await stockOf(db, p.id)).toBe(3);
  });

  it("a new key with no stock left is still rejected", async () => {
    const u = await insertUser(db);
    const p = await insertProduct(db, { stock: 0 });
    const e = await rejection(createOrder(asDb(db), u, orderInput([{ productId: p.id, quantity: 1 }]), { shippingFeeCents: 0 }));
    expect(e).toBeInstanceOf(ValidationError);
  });
});
