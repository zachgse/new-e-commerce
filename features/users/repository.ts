import "server-only";
import { and, asc, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { orders, sessions, users } from "@/lib/db/schema";
import { escapeLike } from "@/lib/utils/sql";
import type { AdminUserQuery } from "./query";

// Explicit column list: password hashes, tokens and account rows are never
// selected anywhere in this module (architecture.md §8).
const safeColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  phone: users.phone,
  role: users.role,
  status: users.status,
  isAnonymous: users.isAnonymous,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

export type UserRow = {
  id: string;
  name: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  role: string;
  status: string;
  isAnonymous: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export async function listUsers(
  query: AdminUserQuery,
  db: Database = defaultDb,
): Promise<{ items: UserRow[]; total: number }> {
  const conds: SQL[] = [];
  if (!query.includeGuests) conds.push(eq(users.isAnonymous, false));
  if (query.role) conds.push(eq(users.role, query.role));
  if (query.status) conds.push(eq(users.status, query.status));
  if (query.q) {
    const like = `%${escapeLike(query.q)}%`;
    conds.push(or(ilike(users.name, like), ilike(users.email, like))!);
  }
  const where = conds.length ? and(...conds) : undefined;
  const pageSize = Math.max(1, query.pageSize);
  const page = Math.max(1, query.page);

  const [items, totals] = await Promise.all([
    db
      .select(safeColumns)
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt), asc(users.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(users).where(where),
  ]);
  return { items, total: totals[0]?.n ?? 0 };
}

export async function findUserById(id: string, db: Database = defaultDb): Promise<UserRow | null> {
  const rows = await db.select(safeColumns).from(users).where(eq(users.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function countOrdersForUser(userId: string, db: Database = defaultDb): Promise<number> {
  const rows = await db.select({ n: count() }).from(orders).where(eq(orders.userId, userId));
  return rows[0]?.n ?? 0;
}

/** Read-only summary rows for the user detail page. */
export async function recentOrdersForUser(
  userId: string,
  limit: number,
  db: Database = defaultDb,
) {
  return db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      totalAmount: orders.totalAmount,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt), asc(orders.id))
    .limit(limit);
}

/**
 * Inside a transaction: lock every active admin row plus the target row
 * (ordered by id so concurrent transactions cannot deadlock). FOR UPDATE
 * re-checks the predicate after waiting, so two admins demoting each other
 * concurrently serialize and the second one sees the committed state.
 */
export async function lockAdminsAndTarget(tx: Database, targetId: string) {
  return tx
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      status: users.status,
      isAnonymous: users.isAnonymous,
    })
    .from(users)
    .where(or(and(eq(users.role, "admin"), eq(users.status, "active")), eq(users.id, targetId)))
    .orderBy(asc(users.id))
    .for("update");
}

export async function updateUserRoleStatus(
  tx: Database,
  id: string,
  values: { role?: string; status?: string },
) {
  await tx.update(users).set(values).where(eq(users.id, id));
}

/** Log the user out everywhere (used on deactivation). */
export async function deleteSessionsForUser(tx: Database, userId: string) {
  await tx.delete(sessions).where(eq(sessions.userId, userId));
}
