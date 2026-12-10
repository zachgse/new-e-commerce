// Fixtures for the admin assistant's write tests (D14 phase 2). Additions only.
import { eq } from "drizzle-orm";
import { adminAssistantActions, categories, orders, products } from "@/lib/db/schema";
import type { AppUser } from "@/lib/auth/session";
import { createOrder } from "@/features/orders/services/order-service";
import { insertOrder, insertUser, type TestDb } from "./db";
import { asDb, orderInput } from "./orders";

/** A real admin row (admin_assistant_actions.admin_id is a foreign key). */
export async function mkAdmin(db: TestDb): Promise<AppUser> {
  const u = await insertUser(db, { role: "admin" });
  return toAppUser(u);
}

export function toAppUser(u: { id: string; email: string; role: string; status?: string | null }): AppUser {
  return {
    id: u.id,
    email: u.email,
    firstName: "",
    lastName: "",
    name: "",
    phone: null,
    role: u.role,
    status: u.status ?? "active",
    isAnonymous: false,
  } as AppUser;
}

/** Everything a propose call must leave untouched. */
export async function snapshotBusiness(db: TestDb) {
  const [p, c, o] = await Promise.all([
    db.select().from(products),
    db.select().from(categories),
    db.select().from(orders),
  ]);
  const byId = <T extends { id: string }>(l: T[]) => [...l].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify({ p: byId(p), c: byId(c), o: byId(o) });
}

export const allProposals = (db: TestDb) => db.select().from(adminAssistantActions);

export async function proposalById(db: TestDb, id: string) {
  const [row] = await db.select().from(adminAssistantActions).where(eq(adminAssistantActions.id, id));
  return row;
}

/** Place a Maya order for the given lines through the real service (deducts stock). */
export async function placeOrder(
  db: TestDb,
  lines: { productId: string; quantity: number }[],
  over: Record<string, unknown> = {},
) {
  const customer = await insertUser(db);
  const r = await createOrder(asDb(db), customer, orderInput(lines, over), { shippingFeeCents: 0 });
  return { ...r, customer };
}

/** A bare order row (no items, no stock effect). */
export async function bareOrder(db: TestDb, over: Partial<typeof orders.$inferInsert> = {}) {
  const customer = await insertUser(db);
  return insertOrder(db, customer.id, over);
}

/** Hooks that do nothing (confirmProposal requires hooks). */
export const noopHooks = () => ({
  productsChanged: () => undefined,
  categoriesChanged: () => undefined,
  orderChanged: () => undefined,
  orderCancelled: () => undefined,
});
