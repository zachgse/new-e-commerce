import "server-only";
import { and, eq, gt, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  adminAssistantActions,
  orders,
  products,
  type AdminAssistantAction,
} from "@/lib/db/schema";
import type { AdminAssistantActionKind } from "@/lib/domain/constants";
import type { ProposalRow, RowResult } from "@/lib/db/types";
import { PROPOSAL_TTL_MINUTES } from "./protocol";

// Data access for admin_assistant_actions (proposals + audit trail, AI-15) and
// the read-only reference lookups the propose tools use. No business rules here.

export type ProposalRecord = AdminAssistantAction;

export async function insertProposal(
  db: Database,
  values: {
    adminId: string;
    kind: AdminAssistantActionKind;
    requestText: string;
    summary: string;
    rows: ProposalRow[];
  },
): Promise<ProposalRecord> {
  const [row] = await db
    .insert(adminAssistantActions)
    .values({
      ...values,
      status: "proposed",
      // DB clock, same clock the claim compares against.
      expiresAt: sql`now() + make_interval(mins => ${PROPOSAL_TTL_MINUTES})`,
    })
    .returning();
  return row;
}

export async function findOwnedProposal(
  db: Database,
  id: string,
  adminId: string,
): Promise<ProposalRecord | null> {
  const [row] = await db
    .select()
    .from(adminAssistantActions)
    .where(and(eq(adminAssistantActions.id, id), eq(adminAssistantActions.adminId, adminId)))
    .limit(1);
  return row ?? null;
}

/**
 * Single-use claim (database.md 9.7): one conditional UPDATE. Returns the row
 * only when this call moved it proposed -> executing (right owner, not expired).
 */
export async function claimProposal(
  db: Database,
  id: string,
  adminId: string,
): Promise<ProposalRecord | null> {
  const [row] = await db
    .update(adminAssistantActions)
    .set({ status: "executing", confirmedAt: sql`now()` })
    .where(
      and(
        eq(adminAssistantActions.id, id),
        eq(adminAssistantActions.adminId, adminId),
        eq(adminAssistantActions.status, "proposed"),
        gt(adminAssistantActions.expiresAt, sql`now()`),
      ),
    )
    .returning();
  return row ?? null;
}

/** Lazily mark a proposal that is past its expiry. Returns true when it did. */
export async function markExpired(db: Database, id: string, adminId: string): Promise<boolean> {
  const rows = await db
    .update(adminAssistantActions)
    .set({ status: "expired" })
    .where(
      and(
        eq(adminAssistantActions.id, id),
        eq(adminAssistantActions.adminId, adminId),
        eq(adminAssistantActions.status, "proposed"),
        lte(adminAssistantActions.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: adminAssistantActions.id });
  return rows.length > 0;
}

/** executing -> completed with the per-row results; completed_at is set in the same UPDATE. */
export async function completeProposal(
  db: Database,
  id: string,
  results: RowResult[],
): Promise<boolean> {
  const rows = await db
    .update(adminAssistantActions)
    .set({ status: "completed", completedAt: sql`now()`, results })
    .where(and(eq(adminAssistantActions.id, id), eq(adminAssistantActions.status, "executing")))
    .returning({ id: adminAssistantActions.id });
  return rows.length > 0;
}

/** proposed -> cancelled (owner only, only while still proposed). */
export async function cancelProposalRow(db: Database, id: string, adminId: string): Promise<boolean> {
  const rows = await db
    .update(adminAssistantActions)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(adminAssistantActions.id, id),
        eq(adminAssistantActions.adminId, adminId),
        eq(adminAssistantActions.status, "proposed"),
        gt(adminAssistantActions.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: adminAssistantActions.id });
  return rows.length > 0;
}

// ------------------------------------------------------- reference lookups

export type ProductRef = {
  id: string;
  slug: string;
  name: string;
  status: string;
  stock: number;
  amount: string;
  description: string | null;
  categoryId: string;
};

const productRefColumns = {
  id: products.id,
  slug: products.slug,
  name: products.name,
  status: products.status,
  stock: products.stock,
  amount: products.amount,
  description: products.description,
  categoryId: products.categoryId,
};

/** Exact-match lookup by product id or slug. */
export async function findProductsByRefs(
  db: Database,
  ids: string[],
  slugs: string[],
): Promise<ProductRef[]> {
  if (ids.length === 0 && slugs.length === 0) return [];
  const conds: SQL[] = [];
  if (ids.length) conds.push(inArray(products.id, ids));
  if (slugs.length) conds.push(inArray(products.slug, slugs));
  return db
    .select(productRefColumns)
    .from(products)
    .where(or(...conds));
}

export type OrderRef = {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  shippingName: string;
};

export async function findOrdersByNumbers(db: Database, numbers: string[]): Promise<OrderRef[]> {
  if (numbers.length === 0) return [];
  return db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      paymentMethod: orders.paymentMethod,
      shippingName: orders.shippingName,
    })
    .from(orders)
    .where(inArray(orders.orderNumber, numbers));
}

export async function findOrderRefById(db: Database, id: string): Promise<OrderRef | null> {
  const [row] = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      paymentMethod: orders.paymentMethod,
      shippingName: orders.shippingName,
    })
    .from(orders)
    .where(eq(orders.id, id))
    .limit(1);
  return row ?? null;
}
