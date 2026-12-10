// autoCompleteShippedOrders (D17): 7-day auto delivery by cron.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { orderStatusHistory, orders } from "@/lib/db/schema";
import { AUTO_DELIVER_AFTER_DAYS, autoDeliverAt } from "@/features/orders/auto-deliver";
import { insertOrder, insertUser, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder, historyOf } from "../helpers/orders";

// Lets a test mutate data between the candidate query and the per-order lock.
const hook = vi.hoisted(() => ({ afterCandidates: null as null | (() => Promise<void>) }));
vi.mock("@/features/orders/repositories/order-repository", async (orig) => {
  const actual = await orig<typeof import("@/features/orders/repositories/order-repository")>();
  return {
    ...actual,
    findAutoDeliverCandidateIds: async (...args: Parameters<typeof actual.findAutoDeliverCandidateIds>) => {
      const ids = await actual.findAutoDeliverCandidateIds(...args);
      await hook.afterCandidates?.();
      return ids;
    },
  };
});

import { autoCompleteShippedOrders } from "@/features/orders/services/order-service";

let db: TestDb;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  hook.afterCandidates = null;
  await truncateAll(db);
});

const NOW = new Date("2026-12-10T12:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - 7 * 86400_000);
const run = (o: Parameters<typeof autoCompleteShippedOrders>[1] = {}) =>
  autoCompleteShippedOrders(asDb(db), { now: NOW, ...o });

async function mk(over: Partial<typeof orders.$inferInsert> = {}) {
  const u = await insertUser(db);
  return insertOrder(db, u.id, { status: "shipped", shippedAt: CUTOFF, ...over });
}

describe("autoDeliverAt", () => {
  it("is shipped time + 7 days by default", () => {
    expect(AUTO_DELIVER_AFTER_DAYS).toBe(7);
    expect(autoDeliverAt(new Date("2026-12-01T00:00:00Z")).toISOString()).toBe("2026-12-08T00:00:00.000Z");
    expect(autoDeliverAt(NOW, -7).getTime()).toBe(CUTOFF.getTime());
  });
});

describe("autoCompleteShippedOrders (D17)", () => {
  it("includes an order shipped exactly at the cutoff; excludes one 1s later", async () => {
    const atCutoff = await mk({ shippedAt: CUTOFF });
    const justAfter = await mk({ shippedAt: new Date(CUTOFF.getTime() + 1000) });
    const r = await run();
    expect(r).toEqual({ delivered: 1, skipped: 0 });
    expect((await getOrder(db, atCutoff.id)).status).toBe("delivered");
    expect((await getOrder(db, justAfter.id)).status).toBe("shipped");
    expect(await historyOf(db, justAfter.id)).toHaveLength(0);
  });

  it("writes one automatic history row with changedBy null", async () => {
    const o = await mk();
    await run();
    const h = await historyOf(db, o.id);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ status: "delivered", changedBy: null });
    expect(h[0].note).toMatch(/automatically/i);
  });

  it("legacy order with null shipped_at uses the latest 'shipped' history row", async () => {
    const old = await mk({ shippedAt: null });
    await db.insert(orderStatusHistory).values([
      { orderId: old.id, status: "shipped", createdAt: new Date("2026-11-01T00:00:00Z") },
    ]);
    // Re-shipped recently (latest row is what counts): not due.
    const reshipped = await mk({ shippedAt: null });
    await db.insert(orderStatusHistory).values([
      { orderId: reshipped.id, status: "shipped", createdAt: new Date("2026-11-01T00:00:00Z") },
      { orderId: reshipped.id, status: "shipped", createdAt: new Date("2026-12-09T00:00:00Z") },
    ]);
    const r = await run();
    expect(r.delivered).toBe(1);
    expect((await getOrder(db, old.id)).status).toBe("delivered");
    expect((await getOrder(db, reshipped.id)).status).toBe("shipped");
  });

  it("no shipped_at and no shipped history: never touched", async () => {
    const o = await mk({ shippedAt: null });
    expect(await run()).toEqual({ delivered: 0, skipped: 0 });
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });

  it("non-shipped orders are untouched even with an old shipped_at", async () => {
    const ids = [];
    for (const status of ["pending", "processing", "delivered", "cancelled"]) {
      ids.push((await mk({ status, shippedAt: new Date("2026-01-01T00:00:00Z") })).id);
    }
    expect(await run()).toEqual({ delivered: 0, skipped: 0 });
    for (const [i, status] of ["pending", "processing", "delivered", "cancelled"].entries()) {
      expect((await getOrder(db, ids[i])).status).toBe(status);
    }
    expect(await db.select().from(orderStatusHistory)).toHaveLength(0);
  });

  it("never changes payment_status (paid, and unpaid COD)", async () => {
    const paid = await mk({ paymentStatus: "paid" });
    const cod = await mk({ paymentMethod: "cod", paymentStatus: "unpaid" });
    await run();
    expect((await getOrder(db, paid.id)).paymentStatus).toBe("paid");
    const c = await getOrder(db, cod.id);
    expect(c.status).toBe("delivered");
    expect(c.paymentStatus).toBe("unpaid");
  });

  it("is idempotent: second run delivers 0 and adds no history", async () => {
    await mk();
    await mk();
    expect((await run()).delivered).toBe(2);
    const before = (await db.select().from(orderStatusHistory)).length;
    expect(await run()).toEqual({ delivered: 0, skipped: 0 });
    expect(await db.select().from(orderStatusHistory)).toHaveLength(before);
  });

  it("respects limit, oldest first, and the rest go next run", async () => {
    const a = await mk({ shippedAt: new Date("2026-11-01T00:00:00Z") });
    const b = await mk({ shippedAt: new Date("2026-11-02T00:00:00Z") });
    const c = await mk({ shippedAt: new Date("2026-11-03T00:00:00Z") });
    expect((await run({ limit: 2 })).delivered).toBe(2);
    expect((await getOrder(db, a.id)).status).toBe("delivered");
    expect((await getOrder(db, b.id)).status).toBe("delivered");
    expect((await getOrder(db, c.id)).status).toBe("shipped");
    expect((await run({ limit: 2 })).delivered).toBe(1);
  });

  it("respects olderThanDays", async () => {
    const o = await mk({ shippedAt: new Date(NOW.getTime() - 3 * 86400_000) });
    expect((await run()).delivered).toBe(0);
    expect((await run({ olderThanDays: 3 })).delivered).toBe(1);
    expect((await getOrder(db, o.id)).status).toBe("delivered");
  });

  it("race: status changed after the candidate query is skipped, not overwritten", async () => {
    const raced = await mk();
    const normal = await mk();
    hook.afterCandidates = async () => {
      await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, raced.id));
    };
    const r = await run();
    expect(r).toEqual({ delivered: 1, skipped: 1 });
    expect((await getOrder(db, raced.id)).status).toBe("cancelled");
    expect(await historyOf(db, raced.id)).toHaveLength(0);
    expect((await getOrder(db, normal.id)).status).toBe("delivered");
  });

  it("race: ship time moved later after the candidate query is skipped", async () => {
    const o = await mk();
    hook.afterCandidates = async () => {
      await db.update(orders).set({ shippedAt: NOW }).where(eq(orders.id, o.id));
    };
    expect(await run()).toEqual({ delivered: 0, skipped: 1 });
    expect((await getOrder(db, o.id)).status).toBe("shipped");
  });
});
