import "server-only";
import type { AppUser } from "@/lib/auth/session";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import type { Database } from "@/lib/db/client";
import type { ProposalRow, RowResult } from "@/lib/db/types";
import type {
  CategoryStatus,
  OrderStatus,
  PaymentStatus,
  ProductStatus,
} from "@/lib/domain/constants";
import { AppError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { UUID_RE } from "@/lib/utils/uuid";
import { SLUG_RE } from "@/features/categories/schemas";
import {
  createCategory,
  getAdminCategory,
  setCategoryStatus,
  updateCategory,
} from "@/features/categories/service";
import {
  cancelOrder,
  updateOrderStatus,
  updatePaymentStatus,
  type ExpectedOrderState,
} from "@/features/orders/services/order-service";
import type { CancelOrderResult } from "@/features/orders/types";
import { recordAdminAudit } from "@/features/audit-log/service";
import type { AuditContext } from "@/features/audit-log/types";
import { createProduct, getAdminProduct, setProductStatus, updateProduct } from "@/features/products/admin/service";
import type { ConfirmProposalInput, ConfirmProposalResult, ConfirmRowResult, CancelProposalResult } from "./protocol";
import { describeError } from "./proposal-tools";
import {
  cancelProposalRow,
  claimProposal,
  completeProposal,
  findOrderRefById,
  findOwnedProposal,
  markExpired,
} from "./repository";

// Confirm / cancel a stored proposal (D14, AI-08..AI-13). Rows run through the
// same services the admin forms use, with the admin as the actor (AI-10). The
// caller (the server action) supplies the cache hooks, because updateTag and
// revalidatePath only work inside a server action.

export type ConfirmHooks = {
  /** Product written/created: expire storefront caches for these slugs. */
  productsChanged(slugs: string[]): void | Promise<void>;
  /** Category written/created. */
  categoriesChanged(): void | Promise<void>;
  /** Order status or payment status changed (no cancel). */
  orderChanged(orderId: string): void | Promise<void>;
  /** Order cancelled: restock caches + expire an open Stripe session. */
  orderCancelled(orderId: string, result: CancelOrderResult): void | Promise<void>;
};

/** A failing cache hook must never turn an applied row into a failed one. */
function guarded(hooks: ConfirmHooks): ConfirmHooks {
  const wrap =
    <A extends unknown[]>(name: string, fn: (...args: A) => void | Promise<void>) =>
    async (...args: A) => {
      try {
        await fn(...args);
      } catch (err) {
        console.error(`[admin-assistant] ${name} hook failed`, err);
      }
    };
  return {
    productsChanged: wrap("productsChanged", hooks.productsChanged),
    categoriesChanged: wrap("categoriesChanged", hooks.categoriesChanged),
    orderChanged: wrap("orderChanged", hooks.orderChanged),
    orderCancelled: wrap("orderCancelled", hooks.orderCancelled),
  };
}

const NOT_FOUND = "That proposal doesn't exist or isn't yours.";
const STALE = (now: string) => `Changed since proposed (now ${now}), ask again.`;

type RowOutcome = { outcome: "applied" | "skipped"; message?: string; entityId?: string };

// --------------------------------------------------------------- row access

const to = (row: ProposalRow, key: string): unknown => row.changes[key]?.to;

function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new ValidationError(`The proposal is missing ${what}.`);
  return value;
}
const optStr = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function entityId(row: ProposalRow): string {
  if (!row.entityId || !UUID_RE.test(row.entityId)) throw new NotFoundError("That record no longer exists.");
  return row.entityId;
}

const expectedStr = (row: ProposalRow, key: string) => optStr(row.expected[key]);
const expectedNum = (row: ProposalRow, key: string) =>
  typeof row.expected[key] === "number" ? (row.expected[key] as number) : undefined;

function expectedOrder(row: ProposalRow): ExpectedOrderState {
  return {
    status: expectedStr(row, "status") as OrderStatus | undefined,
    paymentStatus: expectedStr(row, "paymentStatus") as PaymentStatus | undefined,
  };
}

// ------------------------------------------------------------------- runners

/** `audit` marks every service write of this proposal as source "assistant" (D15). */
type Ctx = { db: Database; admin: AppUser; hooks: ConfirmHooks; audit: AuditContext };
type Runner = (ctx: Ctx, row: ProposalRow) => Promise<RowOutcome>;

const applied = (message?: string, id?: string): RowOutcome => ({ outcome: "applied", message, entityId: id });
const skipped = (message: string): RowOutcome => ({ outcome: "skipped", message });

const runCreateCategory: Runner = async ({ db, admin, hooks, audit }, row) => {
  const slug = optStr(to(row, "slug"));
  const { category } = await createCategory(
    admin,
    {
      name: str(to(row, "name"), "the name"),
      // The proposal shows a placeholder when the slug is generated.
      slug: slug && SLUG_RE.test(slug) ? slug : undefined,
      description: optStr(to(row, "description")),
      status: "active",
    },
    { db, audit },
  );
  await hooks.categoriesChanged();
  return applied(`Created category "${category.name}".`, category.id);
};

const runUpdateCategory: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  const cur = await getAdminCategory(admin, id, { db });
  if (!cur) throw new NotFoundError("That category no longer exists.");
  const name = expectedStr(row, "name") ?? cur.name;
  const status = (expectedStr(row, "status") ?? cur.status) as CategoryStatus;
  // Every re-sent field is guarded under the row lock inside the service transaction (AI-11):
  // a changed field expects its proposed "from", the others the value just read.
  const fromOf = (key: string): string | undefined => {
    const from = row.changes[key]?.from;
    return typeof from === "string" ? from : from === null ? "" : undefined;
  };
  const expected = {
    name,
    status,
    slug: fromOf("slug") ?? cur.slug,
    description: fromOf("description") ?? cur.description ?? "",
  };
  await updateCategory(
    admin,
    id,
    {
      name: optStr(to(row, "name")) ?? name,
      slug: optStr(to(row, "slug")) ?? cur.slug,
      description: optStr(to(row, "description")) ?? cur.description ?? "",
      status,
    },
    { db, expected, audit },
  );
  await hooks.categoriesChanged();
  return applied("Category updated.");
};

const runSetCategoryStatus: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  await setCategoryStatus(admin, id, to(row, "status"), {
    db,
    audit,
    expected: {
      name: expectedStr(row, "name"),
      status: expectedStr(row, "status") as CategoryStatus | undefined,
    },
  });
  await hooks.categoriesChanged();
  return applied(`Category is now ${String(to(row, "status"))}.`);
};

const runCreateProduct: Runner = async ({ db, admin, hooks, audit }, row) => {
  const slug = optStr(to(row, "slug"));
  const { product } = await createProduct(
    admin,
    {
      name: str(to(row, "name"), "the name"),
      slug: slug && SLUG_RE.test(slug) ? slug : "",
      description: optStr(to(row, "description")) ?? "",
      categoryId: str(to(row, "categoryId"), "the category"),
      stock: String(to(row, "stock")),
      amount: str(to(row, "amount"), "the price"),
      status: "inactive", // AI-12: created products are never live
    },
    null,
    { db, audit },
  );
  await hooks.productsChanged([product.slug]);
  return applied(`Created inactive product "${product.name}" (id ${product.id}). Add an image and activate it.`, product.id);
};

const runUpdateProduct: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  const cur = await getAdminProduct(admin, id, { db });
  if (!cur) throw new NotFoundError("That product no longer exists.");

  const expStatus = expectedStr(row, "status") as ProductStatus | undefined;
  const expAmount = expectedStr(row, "amount");
  const expCategory = expectedStr(row, "categoryId");
  const expStock = expectedNum(row, "stock");

  const fromStr = (key: string): string | undefined => {
    const from = row.changes[key]?.from;
    return typeof from === "string" ? from : from === null ? "" : undefined;
  };
  const newStock = typeof to(row, "stock") === "number" ? (to(row, "stock") as number) : undefined;
  try {
    const { product, previousSlug } = await updateProduct(
      admin,
      id,
      {
        name: optStr(to(row, "name")) ?? cur.name,
        slug: cur.slug,
        description: optStr(to(row, "description")) ?? cur.description ?? "",
        categoryId: optStr(to(row, "categoryId")) ?? cur.categoryId,
        amount: optStr(to(row, "amount")) ?? cur.amount,
        // Never changed here; with expected.status the column is not written at all.
        status: expStatus ?? cur.status,
        stock: String(newStock ?? cur.stock),
        // expectedStock makes a stock change a conditional UPDATE (INV: no lost update).
        expectedStock: String(newStock !== undefined ? (expStock ?? cur.stock) : cur.stock),
      },
      null,
      // Checked under the product row lock, in the same transaction as the write.
      // Every field the write re-sends is guarded under the row lock (AI-11): a changed field
      // expects its proposed "from", an unchanged one the value just read.
      {
        db,
        audit,
        expected: {
          status: expStatus,
          amount: expAmount ?? cur.amount,
          categoryId: expCategory ?? cur.categoryId,
          stock: expStock,
          name: fromStr("name") ?? cur.name,
          description: fromStr("description") ?? cur.description ?? "",
          slug: cur.slug,
        },
      },
    );
    await hooks.productsChanged([previousSlug, product.slug]);
    return applied("Product updated.");
  } catch (err) {
    // A concurrent stock change can still lose the conditional UPDATE after the lock check passed.
    if (newStock !== undefined && err instanceof ValidationError) {
      const now = await getAdminProduct(admin, id, { db });
      if (now && expStock !== undefined && now.stock !== expStock) return skipped(STALE(`stock ${now.stock}`));
    }
    throw err;
  }
};

const runSetProductStatus: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  const { product, previousSlug } = await setProductStatus(admin, id, to(row, "status") as ProductStatus, {
    db,
    audit,
    expected: { status: expectedStr(row, "status") as ProductStatus | undefined },
  });
  await hooks.productsChanged([previousSlug, product.slug]);
  return applied(`Product is now ${product.status}.`);
};

const runSetOrderStatus: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  const status = str(to(row, "status"), "the status") as OrderStatus;
  const result = await updateOrderStatus(db, admin, id, status, undefined, { expected: expectedOrder(row), audit });
  await hooks.orderChanged(id);
  return applied(result.changed ? `Order is now ${result.status}.` : `Order was already ${result.status}.`);
};

const runCancelOrder: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  const result = await cancelOrder(db, admin, id, {
    reason: optStr(to(row, "reason")),
    expected: expectedOrder(row),
    audit,
  });
  await hooks.orderCancelled(id, result);
  return applied(
    result.stockRestored ? "Order cancelled and stock restored." : "Order cancelled.",
  );
};

const runSetCodPayment: Runner = async ({ db, admin, hooks, audit }, row) => {
  const id = entityId(row);
  // The payment method never changes, so re-checking it here is race-free (AI-12).
  const order = await findOrderRefById(db, id);
  if (!order) throw new NotFoundError("That order no longer exists.");
  if (order.paymentMethod !== "cod") {
    throw new ValidationError("Only cash-on-delivery orders can be changed here.");
  }
  const result = await updatePaymentStatus(db, admin, id, str(to(row, "paymentStatus"), "the payment status") as PaymentStatus, {
    expected: expectedOrder(row),
    audit,
  });
  await hooks.orderChanged(id);
  return applied(`Payment is now ${result.paymentStatus}.`);
};

const RUNNERS: Record<string, Runner> = {
  create_category: runCreateCategory,
  update_category: runUpdateCategory,
  set_category_status: runSetCategoryStatus,
  create_product: runCreateProduct,
  update_product: runUpdateProduct,
  set_product_status: runSetProductStatus,
  set_order_status: runSetOrderStatus,
  cancel_orders: runCancelOrder,
  set_cod_payment_status: runSetCodPayment,
};

/** Runs one row; every failure becomes a per-row outcome (AI-13), never a thrown error. */
async function runRow(ctx: Ctx, kind: string, row: ProposalRow): Promise<ConfirmRowResult> {
  const runner = RUNNERS[kind];
  if (!runner) return { rowId: row.rowId, outcome: "failed", message: "Unknown proposal type." };
  try {
    const r = await runner(ctx, row);
    return { rowId: row.rowId, outcome: r.outcome, message: r.message, entityId: r.entityId };
  } catch (err) {
    // A stale-state or invalid-transition conflict is "skipped": nothing is wrong, just not applicable now.
    if (err instanceof ConflictError) return { rowId: row.rowId, outcome: "skipped", message: err.message };
    if (err instanceof AppError) return { rowId: row.rowId, outcome: "failed", message: describeError(err) };
    console.error("[admin-assistant] proposal row failed", { kind, rowId: row.rowId }, err);
    return { rowId: row.rowId, outcome: "failed", message: "Something went wrong. This item was not changed." };
  }
}

// ----------------------------------------------------------------- confirm

/**
 * Confirm a proposal. Order of events:
 *   1. load (owner only) and validate the excluded row ids (nothing claimed yet)
 *   2. claim: one conditional UPDATE proposed -> executing (+ confirmed_at);
 *      zero rows -> already used / expired / cancelled
 *   3. run each non-excluded row on its own, in order
 *   4. UPDATE executing -> completed (+ completed_at, results)
 * If the process dies between 2 and 4 the row stays `executing` and is never
 * re-run (single use); its applied rows are visible in the business tables.
 */
export async function confirmProposal(
  db: Database,
  admin: AppUser,
  input: ConfirmProposalInput,
  hooks: ConfirmHooks,
): Promise<ConfirmProposalResult> {
  assertAdminActor(admin);
  if (!UUID_RE.test(input.id)) throw new NotFoundError(NOT_FOUND);
  const existing = await findOwnedProposal(db, input.id, admin.id);
  if (!existing) throw new NotFoundError(NOT_FOUND);

  const excluded = new Set(input.excludedRowIds ?? []);
  const known = new Set(existing.rows.map((r) => r.rowId));
  for (const rid of excluded) {
    if (!known.has(rid)) throw new ValidationError("Some selected rows don't belong to this proposal.");
  }

  // The claim and its audit entry commit together (AUDIT-02); if the entry
  // cannot be written the claim rolls back and nothing runs. The entry is written
  // at claim time, not at completion: the claim is the irreversible step, and
  // completion recording is best-effort (see below), so it could be lost.
  // Per-row outcomes are in the row-level entries and in the proposal's results.
  const audit: AuditContext = { source: "assistant", proposalId: input.id };
  const claimed = await db.transaction(async (tx) => {
    const row = await claimProposal(tx, input.id, admin.id);
    if (!row) return null;
    await recordAdminAudit(tx, {
      actor: { id: admin.id, email: admin.email },
      action: "assistant_proposal.confirm",
      entityType: "assistant_proposal",
      entityId: row.id,
      entityLabel: row.summary,
      changes: { status: { from: "proposed", to: "executing" } },
      metadata: { kind: row.kind, rowCount: row.rows.length, excludedCount: excluded.size },
      audit,
    });
    return row;
  });
  if (!claimed) {
    const fresh = await findOwnedProposal(db, input.id, admin.id);
    if (fresh?.status === "proposed") {
      await markExpired(db, input.id, admin.id);
      throw new ConflictError("This proposal has expired. Ask the assistant again.");
    }
    if (fresh?.status === "expired") throw new ConflictError("This proposal has expired. Ask the assistant again.");
    if (fresh?.status === "cancelled") throw new ConflictError("This proposal was cancelled.");
    throw new ConflictError("This proposal was already confirmed.");
  }

  const ctx: Ctx = { db, admin, hooks: guarded(hooks), audit };
  const results: ConfirmRowResult[] = [];
  for (const row of claimed.rows) {
    if (excluded.has(row.rowId)) {
      results.push({ rowId: row.rowId, outcome: "excluded" });
      continue;
    }
    results.push(await runRow(ctx, claimed.kind, row));
  }

  const stored: RowResult[] = results.map(({ rowId, outcome, message }) =>
    message ? { rowId, outcome, message } : { rowId, outcome },
  );
  // The rows already ran: a failure to record completion must not hide the results from the admin.
  try {
    if (!(await completeProposal(db, input.id, stored))) {
      console.error("[admin-assistant] could not mark proposal completed", input.id);
    }
  } catch (err) {
    console.error("[admin-assistant] could not mark proposal completed", input.id, err);
  }
  return { id: input.id, status: "completed", results };
}

// ------------------------------------------------------------------ cancel

export async function cancelProposal(
  db: Database,
  admin: AppUser,
  id: string,
): Promise<CancelProposalResult> {
  assertAdminActor(admin);
  if (!UUID_RE.test(id)) throw new NotFoundError(NOT_FOUND);
  // The UPDATE and its audit entry commit together; no entry when it did not transition.
  const cancelled = await db.transaction(async (tx) => {
    if (!(await cancelProposalRow(tx, id, admin.id))) return false;
    const row = await findOwnedProposal(tx, id, admin.id);
    await recordAdminAudit(tx, {
      actor: { id: admin.id, email: admin.email },
      action: "assistant_proposal.cancel",
      entityType: "assistant_proposal",
      entityId: id,
      entityLabel: row?.summary ?? "",
      changes: { status: { from: "proposed", to: "cancelled" } },
      metadata: row ? { kind: row.kind } : null,
      audit: { source: "assistant", proposalId: id },
    });
    return true;
  });
  if (cancelled) return { id, status: "cancelled" };
  const fresh = await findOwnedProposal(db, id, admin.id);
  if (!fresh) throw new NotFoundError(NOT_FOUND);
  if (fresh.status === "cancelled") return { id, status: "cancelled" }; // idempotent
  if (fresh.status === "proposed") {
    await markExpired(db, id, admin.id);
    throw new ConflictError("This proposal has expired.");
  }
  if (fresh.status === "expired") throw new ConflictError("This proposal has expired.");
  throw new ConflictError("This proposal was already confirmed and can't be cancelled.");
}
