// Real-Postgres concurrency checks (INV-04/05, ORD idempotency, INV-06/07).
// PGlite is single-connection, so it cannot exercise row locks. This file runs
// ONLY when TEST_DATABASE_URL is set; otherwise every test is skipped.
//
//   docker compose exec db createdb -U pasabuy pasabuy_test
//   TEST_DATABASE_URL=postgres://pasabuy:pasabuy@localhost:5432/pasabuy_test npm test
//
// Safety: it connects to TEST_DATABASE_URL only to CREATE a throwaway database
// (pasabuy_conc_<random>), migrates that, runs the tests there, and drops it.
// It refuses to run against a database named "pasabuy" (the dev database).
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import { adminAssistantActions, categories, orders, products, users } from "@/lib/db/schema";
import type { Database } from "@/lib/db/client";
import { cancelOrder, createOrder } from "@/features/orders/services/order-service";
import { ConflictError, ValidationError } from "@/lib/errors";
import type { AppUser } from "@/lib/auth/session";
import { runProposalTool } from "@/features/admin-assistant/proposal-tools";
import { cancelProposal, confirmProposal } from "@/features/admin-assistant/proposal-service";
import { finalizeMayaCheckout, signCheckoutPayload } from "@/features/orders/services/maya-checkout";
import type { PaymentProvider } from "@/features/payments/types";
import { orderInput } from "../helpers/orders";
import { noopHooks, toAppUser } from "../helpers/assistant";

// Signing the checkout metadata needs BETTER_AUTH_SECRET; fall back to a fixed test value
// when the full environment is not configured (the real getEnv wins when it is).
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    getEnv: () => {
      try {
        return original.getEnv();
      } catch {
        return { BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234" } as ReturnType<typeof original.getEnv>;
      }
    },
  };
});

const URL_ = process.env.TEST_DATABASE_URL;

describe.skipIf(!URL_)("real Postgres concurrency", () => {
  const dbName = `pasabuy_conc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  let admin: Pool;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const d = () => db as unknown as Database;

  beforeAll(async () => {
    const base = new URL(URL_!);
    const baseName = base.pathname.replace(/^\//, "");
    if (baseName === "pasabuy" || baseName === "") {
      throw new Error("Refusing to run: TEST_DATABASE_URL must not point at the dev database.");
    }
    admin = new Pool({ connectionString: URL_, max: 1 });
    await admin.query(`create database ${dbName}`);
    const url = new URL(URL_!);
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 40 });
    db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`drop database if exists ${dbName} with (force)`);
      await admin.end();
    }
  });

  let n = 0;
  async function mkUser(role: "customer" | "admin" = "customer") {
    const [u] = await db
      .insert(users)
      .values({ email: `c${++n}-${randomUUID()}@example.com`, role })
      .returning();
    return u;
  }
  async function mkProduct(stock: number) {
    const [c] = await db
      .insert(categories)
      .values({ name: `Misc ${randomUUID()}`, slug: `misc-${randomUUID()}` })
      .returning();
    const [p] = await db
      .insert(products)
      .values({ slug: `p-${randomUUID()}`, name: "Widget", categoryId: c.id, amount: "10.00", stock })
      .returning();
    return p;
  }
  const stock = async (id: string) =>
    (await db.select({ s: products.stock }).from(products).where(eq(products.id, id)))[0].s;

  it("30 concurrent orders for a product with stock 5: exactly 5 succeed, stock ends at 0", async () => {
    const p = await mkProduct(5);
    const customers = await Promise.all(Array.from({ length: 30 }, () => mkUser()));
    const results = await Promise.allSettled(
      customers.map((c) =>
        createOrder(d(), c, orderInput([{ productId: p.id, quantity: 1 }]), { shippingFeeCents: 0 }),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(5);
    expect(failed).toHaveLength(25);
    expect(failed.every((f) => f.reason instanceof ValidationError)).toBe(true);
    expect(await stock(p.id)).toBe(0);
    const rows = await db.select().from(orders).where(sql`id in (select order_id from order_items where product_id = ${p.id})`);
    expect(rows).toHaveLength(5);
  });

  it("concurrent orders with larger quantities never oversell", async () => {
    const p = await mkProduct(10);
    const customers = await Promise.all(Array.from({ length: 12 }, () => mkUser()));
    const results = await Promise.allSettled(
      customers.map((c) =>
        createOrder(d(), c, orderInput([{ productId: p.id, quantity: 3 }]), { shippingFeeCents: 0 }),
      ),
    );
    const okCount = results.filter((r) => r.status === "fulfilled").length;
    expect(okCount).toBe(3); // 3 x 3 = 9 <= 10 < 12
    expect(await stock(p.id)).toBe(1);
  });

  it("concurrent submissions with the same idempotency key create exactly one order", async () => {
    const p = await mkProduct(10);
    const c = await mkUser();
    const key = randomUUID();
    const input = () => orderInput([{ productId: p.id, quantity: 2 }], { idempotencyKey: key });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => createOrder(d(), c, input(), { shippingFeeCents: 0 })),
    );
    expect(new Set(results.map((r) => r.orderId)).size).toBe(1);
    const mine = await db.select().from(orders).where(eq(orders.userId, c.id));
    expect(mine).toHaveLength(1);
    expect(await stock(p.id)).toBe(8); // deducted once
  });

  it("the same idempotency key with scarce stock does not fail the duplicate (returns the winner's order)", async () => {
    const p = await mkProduct(1);
    const c = await mkUser();
    const key = randomUUID();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        createOrder(d(), c, orderInput([{ productId: p.id, quantity: 1 }], { idempotencyKey: key }), {
          shippingFeeCents: 0,
        }),
      ),
    );
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await stock(p.id)).toBe(0);
  });

  it("concurrent cancels of one order restore stock exactly once", async () => {
    const p = await mkProduct(10);
    const c = await mkUser();
    const adm = await mkUser("admin");
    const placed = await createOrder(d(), c, orderInput([{ productId: p.id, quantity: 4 }]), {
      shippingFeeCents: 0,
    });
    expect(await stock(p.id)).toBe(6);
    const actors = [
      { id: c.id, role: "customer" as const, status: "active" },
      { id: adm.id, role: "admin" as const, status: "active" },
    ];
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => cancelOrder(d(), actors[i % 2], placed.orderId)),
    );
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(results.filter((r) => r.stockRestored)).toHaveLength(1);
    expect(await stock(p.id)).toBe(10);
    // a later retry is still a no-op
    expect((await cancelOrder(d(), actors[1], placed.orderId)).stockRestored).toBe(false);
    expect(await stock(p.id)).toBe(10);
  });

  it("an order and a cancel racing on different orders keep stock consistent", async () => {
    const p = await mkProduct(4);
    const c = await mkUser();
    const first = await createOrder(d(), c, orderInput([{ productId: p.id, quantity: 4 }]), {
      shippingFeeCents: 0,
    });
    const buyers = await Promise.all(Array.from({ length: 6 }, () => mkUser()));
    const [, ...rest] = await Promise.allSettled([
      cancelOrder(d(), { id: c.id, role: "customer", status: "active" }, first.orderId),
      ...buyers.map((b) =>
        createOrder(d(), b, orderInput([{ productId: p.id, quantity: 1 }]), { shippingFeeCents: 0 }),
      ),
    ]);
    const bought = rest.filter((r) => r.status === "fulfilled").length;
    // Whatever interleaving happened, stock = 4 (restored) - bought, and never negative.
    expect(await stock(p.id)).toBe(4 - bought);
    expect(bought).toBeLessThanOrEqual(4);
  });

  // ------------------------------------------- checkout-first Maya finalize (D4/D6)

  /** A paid Maya checkout (2 x 10.00) with valid signed metadata, served by a stub provider. */
  function paidMayaCheckout(userId: string, productId: string, over: { key?: string; qty?: number } = {}) {
    const ref = randomUUID();
    const qty = over.qty ?? 2;
    const payload = {
      ref,
      uid: userId,
      key: over.key ?? randomUUID(),
      email: "juan@example.com",
      ship: { name: "Juan", phone: "0917", address: "1 Rizal St" },
      pm: "maya" as const,
      items: [{ id: productId, qty, cents: 1000 }],
      fee: 0,
      total: 1000 * qty,
      iat: Date.now(),
    };
    const provider = {
      name: "maya" as const,
      createCheckoutSession: vi.fn(),
      getPaymentReference: vi.fn(async () => null),
      getPaymentState: vi.fn(async () => ({
        status: "paid" as const,
        amountCents: payload.total,
        currency: "PHP",
        paymentId: `co_${ref}`,
      })),
      getCheckout: vi.fn(async () => ({
        checkoutId: `co_${ref}`,
        referenceNumber: ref,
        metadata: signCheckoutPayload(payload),
        createdAt: null,
      })),
    } satisfies PaymentProvider;
    return { ref, provider };
  }

  it("20 concurrent finalizes of one paid reference create exactly one order and deduct stock once", async () => {
    const p = await mkProduct(10);
    const c = await mkUser();
    const { ref, provider } = paidMayaCheckout(c.id, p.id);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => finalizeMayaCheckout(d(), ref, provider)),
    );
    expect(results.filter((r) => r.stockDeducted)).toHaveLength(1);
    const mine = await db.select().from(orders).where(eq(orders.userId, c.id));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: ref, status: "processing", paymentStatus: "paid" });
    expect(await stock(p.id)).toBe(8);
  });

  it("concurrent finalizes of two paid checkouts for one attempt make one order and one refund note", async () => {
    const p = await mkProduct(10);
    const c = await mkUser();
    const key = randomUUID();
    const a = paidMayaCheckout(c.id, p.id, { key });
    const b = paidMayaCheckout(c.id, p.id, { key });
    await Promise.all([
      ...Array.from({ length: 5 }, () => finalizeMayaCheckout(d(), a.ref, a.provider)),
      ...Array.from({ length: 5 }, () => finalizeMayaCheckout(d(), b.ref, b.provider)),
    ]);
    const mine = await db.select().from(orders).where(eq(orders.userId, c.id));
    expect(mine).toHaveLength(1);
    expect(await stock(p.id)).toBe(8);
    const notes = await db
      .select()
      .from(schema.orderStatusHistory)
      .where(eq(schema.orderStatusHistory.orderId, mine[0].id));
    expect(notes.filter((n) => /refund/i.test(n.note ?? ""))).toHaveLength(1);
  });

  it("concurrent paid checkouts for scarce stock never oversell: the rest are cancelled + paid", async () => {
    const p = await mkProduct(5);
    const buyers = await Promise.all(Array.from({ length: 10 }, () => mkUser()));
    const checkouts = buyers.map((b) => paidMayaCheckout(b.id, p.id, { qty: 1 }));
    await Promise.all(checkouts.map((c) => finalizeMayaCheckout(d(), c.ref, c.provider)));
    const rows = await db
      .select()
      .from(orders)
      .where(sql`id in (${sql.join(checkouts.map((c) => sql`${c.ref}::uuid`), sql`, `)})`);
    expect(rows).toHaveLength(10);
    expect(rows.filter((r) => r.status === "processing")).toHaveLength(5);
    expect(rows.filter((r) => r.status === "cancelled" && r.paymentStatus === "paid")).toHaveLength(5);
    expect(await stock(p.id)).toBe(0);
  });

  // ---------------------------------------------------------- admin assistant (D14)

  describe("admin assistant proposals", () => {
    async function mkAdminUser() {
      return toAppUser(await mkUser("admin"));
    }
    async function propose(adminUser: AppUser, name: string, args: unknown) {
      const out = await runProposalTool(name, args, { admin: adminUser, db: d(), requestText: "concurrency" });
      if (!out.proposal) throw new Error(`propose failed: ${JSON.stringify(out.model)}`);
      return out.proposal.id;
    }
    const orderNumberOf = async (id: string) =>
      (await db.select({ n: orders.orderNumber }).from(orders).where(eq(orders.id, id)))[0].n;
    const proposalStatus = async (id: string) =>
      (await db.select().from(adminAssistantActions).where(eq(adminAssistantActions.id, id)))[0];

    it("concurrent confirms of one proposal: exactly one succeeds and the effects apply once", async () => {
      const adminUser = await mkAdminUser();
      const p = await mkProduct(10);
      const customer = await mkUser();
      const placed = await createOrder(d(), customer, orderInput([{ productId: p.id, quantity: 4 }]), { shippingFeeCents: 0 });
      expect(await stock(p.id)).toBe(6);
      const num = await orderNumberOf(placed.orderId);
      const id = await propose(adminUser, "propose_cancel_orders", { orders: [num] });

      const settled = await Promise.allSettled(
        Array.from({ length: 12 }, () => confirmProposal(d(), adminUser, { id }, noopHooks())),
      );
      const ok = settled.filter((s) => s.status === "fulfilled");
      const lost = settled.filter((s) => s.status === "rejected") as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(lost).toHaveLength(11);
      expect(lost.every((l) => l.reason instanceof ConflictError)).toBe(true);
      expect(await stock(p.id)).toBe(10); // restored exactly once
      const row = await proposalStatus(id);
      expect(row.status).toBe("completed");
      expect(row.results).toEqual([expect.objectContaining({ rowId: "r1", outcome: "applied" })]);
    });

    it("concurrent confirms of a create proposal create exactly one record", async () => {
      const adminUser = await mkAdminUser();
      const name = `Candy ${randomUUID()}`;
      const id = await propose(adminUser, "propose_create_category", { name });
      const settled = await Promise.allSettled(Array.from({ length: 8 }, () => confirmProposal(d(), adminUser, { id }, noopHooks())));
      expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
      expect(await db.select().from(categories).where(eq(categories.name, name))).toHaveLength(1);
    });

    it("a confirm racing a cancel: exactly one of them wins and the row ends consistent", async () => {
      const adminUser = await mkAdminUser();
      const name = `Race ${randomUUID()}`;
      const id = await propose(adminUser, "propose_create_category", { name });
      const [c, x] = await Promise.allSettled([confirmProposal(d(), adminUser, { id }, noopHooks()), cancelProposal(d(), adminUser, id)]);
      const created = await db.select().from(categories).where(eq(categories.name, name));
      const row = await proposalStatus(id);
      if (c.status === "fulfilled") {
        expect(x.status).toBe("rejected");
        expect(row.status).toBe("completed");
        expect(created).toHaveLength(1);
      } else {
        expect(x.status).toBe("fulfilled");
        expect(row.status).toBe("cancelled");
        expect(created).toHaveLength(0);
      }
    });

    it("a proposal cancel racing a manual cancel of the same order restores stock exactly once", async () => {
      const adminUser = await mkAdminUser();
      for (let round = 0; round < 5; round++) {
        const p = await mkProduct(10);
        const customer = await mkUser();
        const placed = await createOrder(d(), customer, orderInput([{ productId: p.id, quantity: 3 }]), { shippingFeeCents: 0 });
        const id = await propose(adminUser, "propose_cancel_orders", { orders: [await orderNumberOf(placed.orderId)] });
        await Promise.allSettled([
          confirmProposal(d(), adminUser, { id }, noopHooks()),
          cancelOrder(d(), { id: customer.id, role: "customer", status: "active" }, placed.orderId),
          cancelOrder(d(), adminUser, placed.orderId),
        ]);
        expect(await stock(p.id)).toBe(10);
        const [o] = await db.select().from(orders).where(eq(orders.id, placed.orderId));
        expect(o.status).toBe("cancelled");
      }
    });

    it("a proposed stock update racing with orders on the same product: never negative, applied or skipped consistently", async () => {
      const adminUser = await mkAdminUser();
      for (const [start, target] of [
        [10, 20],
        [6, 2],
        [4, 0],
      ] as const) {
        const p = await mkProduct(start);
        const id = await propose(adminUser, "propose_update_product", { items: [{ product: p.slug, stock: target }] });
        const buyers = await Promise.all(Array.from({ length: 8 }, () => mkUser()));
        const [res, ...orderResults] = await Promise.allSettled([
          confirmProposal(d(), adminUser, { id }, noopHooks()),
          ...buyers.map((b) => createOrder(d(), b, orderInput([{ productId: p.id, quantity: 1 }]), { shippingFeeCents: 0 })),
        ]);
        const bought = orderResults.filter((r) => r.status === "fulfilled").length;
        const final = await stock(p.id);
        expect(final).toBeGreaterThanOrEqual(0);
        expect(res.status).toBe("fulfilled");
        const outcome = (res as PromiseFulfilledResult<{ results: { outcome: string }[] }>).value.results[0].outcome;
        expect(["applied", "skipped"]).toContain(outcome);
        if (outcome === "skipped") {
          // No lost update: the stock edit never happened, orders alone moved it.
          expect(final).toBe(start - bought);
        } else {
          // Applied only if no order had committed first, so every bought unit came out of the new stock.
          expect(final).toBe(target - bought);
          expect(bought).toBeLessThanOrEqual(target);
        }
      }
    });

    it("a product price proposal confirmed while orders arrive does not overwrite the orders' stock", async () => {
      const adminUser = await mkAdminUser();
      const p = await mkProduct(20);
      const id = await propose(adminUser, "propose_update_product", { items: [{ product: p.slug, price: 12.5 }] });
      const buyers = await Promise.all(Array.from({ length: 10 }, () => mkUser()));
      const [res, ...orderResults] = await Promise.allSettled([
        confirmProposal(d(), adminUser, { id }, noopHooks()),
        ...buyers.map((b) => createOrder(d(), b, orderInput([{ productId: p.id, quantity: 1 }]), { shippingFeeCents: 0 })),
      ]);
      const bought = orderResults.filter((r) => r.status === "fulfilled").length;
      expect(await stock(p.id)).toBe(20 - bought);
      expect(res.status).toBe("fulfilled");
    });
  });
});
