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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import { categories, orders, products, users } from "@/lib/db/schema";
import type { Database } from "@/lib/db/client";
import { cancelOrder, createOrder } from "@/features/orders/services/order-service";
import { ValidationError } from "@/lib/errors";
import { orderInput } from "../helpers/orders";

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
});
