import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";

export type Schema = typeof schema;

/**
 * Database handle accepted by repositories/services. Satisfied by the
 * node-postgres drizzle instance, a PGlite drizzle instance, and the `tx`
 * passed to `db.transaction(async (tx) => ...)` on either.
 */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;
/** A transaction handle (same query API as Database). */
export type Tx = Database;
export type DbOrTx = Database;

const globalForDb = globalThis as unknown as {
  __pasabuyPool?: Pool;
  __pasabuyDb?: NodePgDatabase<Schema>;
};

function createDb(): NodePgDatabase<Schema> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = (globalForDb.__pasabuyPool ??= new Pool({ connectionString: url }));
  return drizzle(pool, { schema });
}

/** Lazily creates the pool/drizzle instance on first use (dev singleton on globalThis). */
export function getDb(): NodePgDatabase<Schema> {
  return (globalForDb.__pasabuyDb ??= createDb());
}

/**
 * Lazy proxy over `getDb()`: importing this module never needs DATABASE_URL;
 * the first property access does. Methods are bound to the real instance.
 */
export const db: NodePgDatabase<Schema> = new Proxy({} as NodePgDatabase<Schema>, {
  get(_t, prop) {
    const real = getDb();
    const value = Reflect.get(real, prop, real);
    return typeof value === "function" ? value.bind(real) : value;
  },
  has: (_t, prop) => Reflect.has(getDb(), prop),
  set: (_t, prop, value) => Reflect.set(getDb(), prop, value),
  getPrototypeOf: () => Object.getPrototypeOf(getDb()),
});
export { schema };
