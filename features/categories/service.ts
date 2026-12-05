import "server-only";
import { randomBytes } from "node:crypto";
import type { AppUser } from "@/lib/auth/session";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { parseInput } from "@/lib/actions/run-action";
import { db as defaultDb, type Database } from "@/lib/db/client";
import type { CategoryStatus } from "@/lib/domain/constants";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { isUniqueViolation } from "@/features/products/admin/repository";
import { diffChanges, isEmptyChanges } from "@/features/audit-log/diff";
import { recordAdminAudit } from "@/features/audit-log/service";
import type { AuditContext } from "@/features/audit-log/types";
import * as repo from "./repository";
import { categoryInputSchema, categoryStatusSchema, MAX_CATEGORY_SLUG, slugify } from "./schemas";
import type { AdminCategory } from "./types";

// Admin category business rules (CAT-01..08, decisions.md D9). Every entry
// point takes the acting user (resolved by the caller via requireAdmin()) and
// re-asserts it. Admin data is always request-time (never cached).

/**
 * Stale-state guard (admin assistant, AI-11): values the category must still
 * have. Checked under the row lock of the transaction that writes.
 */
export type ExpectedCategory = { name?: string; status?: CategoryStatus; slug?: string; description?: string };
export type CategoryDeps = { db?: Database; audit?: AuditContext };
export type CategoryWriteDeps = CategoryDeps & { expected?: ExpectedCategory };

function assertExpectedCategory(
  row: { name: string; status: string; slug: string; description: string | null },
  expected: ExpectedCategory | undefined,
) {
  if (!expected) return;
  if (expected.name !== undefined && row.name !== expected.name) {
    throw new ConflictError(`Changed since proposed (now named "${row.name}"), ask again.`);
  }
  if (expected.status !== undefined && row.status !== expected.status) {
    throw new ConflictError(`Changed since proposed (now ${row.status}), ask again.`);
  }
  if (expected.slug !== undefined && row.slug !== expected.slug) {
    throw new ConflictError(`Changed since proposed (slug is now "${row.slug}"), ask again.`);
  }
  if (expected.description !== undefined && (row.description ?? "") !== expected.description) {
    throw new ConflictError("Changed since proposed (the description was edited), ask again.");
  }
}

const NAME_TAKEN = "A category with that name already exists.";
const SLUG_TAKEN = "That slug is already in use. Choose another.";
const NOT_FOUND = "That category no longer exists.";

export function toAdminCategory(row: repo.CategoryWithCount): AdminCategory {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    status: row.status as CategoryStatus,
    productCount: row.productCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAdminCategoriesWithCounts(
  actor: AppUser,
  deps: CategoryDeps = {},
): Promise<AdminCategory[]> {
  assertAdminActor(actor);
  const rows = await repo.listAllWithCounts(deps.db ?? defaultDb);
  return rows.map(toAdminCategory);
}

export async function getAdminCategory(
  actor: AppUser,
  id: string,
  deps: CategoryDeps = {},
): Promise<AdminCategory | null> {
  assertAdminActor(actor);
  const row = await repo.findWithCount(id, deps.db ?? defaultDb);
  return row ? toAdminCategory(row) : null;
}

async function freeSlug(base: string, db: Database): Promise<string> {
  const root = base.slice(0, MAX_CATEGORY_SLUG - 12).replace(/-+$/g, "") || "category";
  if (!(await repo.slugExists(root, undefined, db))) return root;
  for (let i = 2; i <= 50; i++) {
    const candidate = `${root}-${i}`;
    if (!(await repo.slugExists(candidate, undefined, db))) return candidate;
  }
  return `${root}-${randomBytes(4).toString("hex")}`;
}

/** Turn a lost unique-index race into a friendly field error. */
async function rethrowUnique(err: unknown, name: string, id: string | undefined, db: Database): Promise<never> {
  if (isUniqueViolation(err)) {
    if (await repo.nameExists(name, id, db)) throw new ValidationError(undefined, { name: NAME_TAKEN });
    throw new ValidationError(undefined, { slug: SLUG_TAKEN });
  }
  throw err;
}

/** Audit fields of a category row; `before` null = create. */
function categoryChanges(before: repo.CategoryRow | null, after: repo.CategoryRow) {
  return diffChanges({
    name: [before?.name, after.name],
    slug: [before?.slug, after.slug],
    description: [before?.description, after.description],
    status: [before?.status, after.status],
  });
}

function archiveBlockedMessage(name: string, n: number): string {
  const subject = n === 1 ? "1 product still uses" : `${n} products still use`;
  const them = n === 1 ? "that product" : "those products";
  return `Cannot archive "${name}": ${subject} it. Reassign or archive ${them} first.`;
}

export async function createCategory(
  actor: AppUser,
  raw: unknown,
  deps: CategoryDeps = {},
): Promise<{ category: AdminCategory }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const input = parseInput(categoryInputSchema, raw);

  if (await repo.nameExists(input.name, undefined, db)) {
    throw new ValidationError(undefined, { name: NAME_TAKEN });
  }
  let slug: string;
  if (input.slug) {
    if (await repo.slugExists(input.slug, undefined, db)) {
      throw new ValidationError(undefined, { slug: SLUG_TAKEN });
    }
    slug = input.slug;
  } else {
    slug = await freeSlug(slugify(input.name), db);
  }

  try {
    // Insert + audit entry in one transaction (AUDIT-02).
    const row = await db.transaction(async (tx) => {
      const inserted = await repo.insert(
        { name: input.name, slug, description: input.description ?? null, status: input.status },
        tx,
      );
      await recordAdminAudit(tx, {
        actor: { id: actor.id, email: actor.email },
        action: "category.create",
        entityType: "category",
        entityId: inserted.id,
        entityLabel: inserted.name,
        changes: categoryChanges(null, inserted),
        audit: deps.audit,
      });
      return inserted;
    });
    return { category: toAdminCategory({ ...row, productCount: 0 }) };
  } catch (err) {
    return rethrowUnique(err, input.name, undefined, db);
  }
}

/**
 * Write category values. Moving to `archived` runs in a transaction that locks
 * the category row, so a concurrent product assignment (which takes a share
 * lock) cannot slip in between the count and the update (CAT-06).
 */
async function writeCategory(
  db: Database,
  id: string,
  values: Partial<repo.CategoryWrite>,
  currentStatus: string,
  expected: ExpectedCategory | undefined,
  record: { actor: AppUser; action: "category.update" | "category.status_change"; audit?: AuditContext },
): Promise<repo.CategoryRow> {
  const archiving = values.status === "archived" && currentStatus !== "archived";
  // Always a transaction, so the write and its audit entry commit together
  // (AUDIT-02). The row is always locked FOR UPDATE and is the diff's "from".
  return db.transaction(async (tx) => {
    const locked = await repo.lockById(id, "update", tx);
    if (!locked) throw new NotFoundError(NOT_FOUND);
    assertExpectedCategory(locked, expected);
    if (archiving && locked.status !== "archived") {
      const n = await repo.countNonArchivedProducts(id, tx);
      if (n > 0) {
        const msg = archiveBlockedMessage(values.name ?? locked.name, n);
        throw new ValidationError(msg, { status: msg });
      }
    }
    const row = await repo.updateById(id, values, tx);
    if (!row) throw new NotFoundError(NOT_FOUND);
    // An update that changed nothing leaves no entry (AUDIT-01).
    const changes = categoryChanges(locked, row);
    if (!isEmptyChanges(changes)) {
      await recordAdminAudit(tx, {
        actor: { id: record.actor.id, email: record.actor.email },
        action: record.action,
        entityType: "category",
        entityId: row.id,
        entityLabel: row.name,
        changes,
        audit: record.audit,
      });
    }
    return row;
  });
}

export async function updateCategory(
  actor: AppUser,
  id: string,
  raw: unknown,
  deps: CategoryWriteDeps = {},
): Promise<{ category: AdminCategory; previousSlug: string }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const existing = await repo.findById(id, db);
  if (!existing) throw new NotFoundError(NOT_FOUND);

  const input = parseInput(categoryInputSchema, raw);
  if (await repo.nameExists(input.name, id, db)) {
    throw new ValidationError(undefined, { name: NAME_TAKEN });
  }
  const slug = input.slug ?? existing.slug;
  if (slug !== existing.slug && (await repo.slugExists(slug, id, db))) {
    throw new ValidationError(undefined, { slug: SLUG_TAKEN });
  }

  try {
    await writeCategory(
      db,
      id,
      { name: input.name, slug, description: input.description ?? null, status: input.status },
      existing.status,
      deps.expected,
      { actor, action: "category.update", audit: deps.audit },
    );
  } catch (err) {
    return rethrowUnique(err, input.name, id, db);
  }
  const fresh = await repo.findWithCount(id, db);
  if (!fresh) throw new NotFoundError(NOT_FOUND);
  return { category: toAdminCategory(fresh), previousSlug: existing.slug };
}

/** Activate / deactivate / archive. Categories are never hard-deleted (CAT-07). */
export async function setCategoryStatus(
  actor: AppUser,
  id: string,
  status: unknown,
  deps: CategoryWriteDeps = {},
): Promise<{ category: AdminCategory; previousSlug: string }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const parsed = categoryStatusSchema.safeParse(status);
  if (!parsed.success) throw new ValidationError("Choose a valid status.", { status: "Choose a valid status." });
  const existing = await repo.findById(id, db);
  if (!existing) throw new NotFoundError(NOT_FOUND);

  await writeCategory(db, id, { status: parsed.data }, existing.status, deps.expected, {
    actor,
    action: "category.status_change",
    audit: deps.audit,
  });
  const fresh = await repo.findWithCount(id, db);
  if (!fresh) throw new NotFoundError(NOT_FOUND);
  return { category: toAdminCategory(fresh), previousSlug: existing.slug };
}
