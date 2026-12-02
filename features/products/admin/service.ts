import "server-only";
import { randomBytes } from "node:crypto";
import type { AppUser } from "@/lib/auth/session";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { parseInput } from "@/lib/actions/run-action";
import type { CategoryStatus, ProductStatus } from "@/lib/domain/constants";
import { toCents } from "@/lib/domain/money";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { getStorage, validateImageUpload, type StorageAdapter } from "@/lib/storage";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import * as categoryRepo from "@/features/categories/repository";
import type { CategoryOption } from "@/features/categories/types";
import type { AdminProductQuery } from "./query";
import * as repo from "./repository";
import { parseExpectedStock, productInputSchema, productStatusSchema, slugify } from "./schemas";
import type { AdminProduct, AdminProductPage } from "./types";

// Admin product business rules (PROD-01..10). Every entry point takes the
// acting user (resolved by the caller via requireAdmin()) and re-asserts it.
// No function here reads a cache; admin data is always request-time.

export type ProductDeps = { db?: Database; storage?: StorageAdapter };

const UPLOAD_PREFIX = "/media/";
const SLUG_TAKEN = "That slug is already in use. Choose another.";

export function toAdminProduct(row: repo.AdminProductRow): AdminProduct {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    categoryId: row.categoryId,
    category: row.categoryName,
    categoryStatus: row.categoryStatus as CategoryStatus,
    image: row.image,
    amount: row.amount,
    priceCents: toCents(row.amount),
    stock: row.stock,
    status: row.status as ProductStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAdminProducts(
  actor: AppUser,
  query: AdminProductQuery,
  deps: ProductDeps = {},
): Promise<AdminProductPage> {
  assertAdminActor(actor);
  const { items, total } = await repo.listAll(query, deps.db ?? defaultDb);
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  return {
    items: items.map(toAdminProduct),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages,
  };
}

/** All products, all statuses, for the client-side data table. */
export async function listAllAdminProducts(actor: AppUser, deps: ProductDeps = {}): Promise<AdminProduct[]> {
  assertAdminActor(actor);
  const rows = await repo.listEvery(deps.db ?? defaultDb);
  return rows.map(toAdminProduct);
}

/** Every category (all statuses) for the product form and the table filter. */
export async function listAdminCategories(actor: AppUser, deps: ProductDeps = {}): Promise<CategoryOption[]> {
  assertAdminActor(actor);
  const rows = await categoryRepo.listOptions(deps.db ?? defaultDb);
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status as CategoryStatus }));
}

export async function getAdminProduct(
  actor: AppUser,
  id: string,
  deps: ProductDeps = {},
): Promise<AdminProduct | null> {
  assertAdminActor(actor);
  const row = await repo.findDetailedById(id, deps.db ?? defaultDb);
  return row ? toAdminProduct(row) : null;
}

/**
 * A product may only be assigned an existing, active category; an edit may
 * keep its current one whatever its status (CAT-09). Takes a share lock on the
 * category row so a concurrent archive (which takes an update lock) cannot slip
 * past: call inside the same transaction as the product write.
 */
async function assertAssignableCategory(
  tx: Database,
  categoryId: string,
  currentCategoryId?: string,
  productStatus?: string,
) {
  const category = await categoryRepo.lockById(categoryId, "share", tx);
  if (!category) throw new ValidationError(undefined, { categoryId: "Choose a valid category." });
  if (category.status !== "active" && category.id !== currentCategoryId) {
    throw new ValidationError(undefined, {
      categoryId: "That category is not active. Choose an active category.",
    });
  }
  // An archived category must never hold a non-archived product (CAT-06).
  if (category.status === "archived" && productStatus !== undefined && productStatus !== "archived") {
    throw new ValidationError(undefined, {
      status: "This product's category is archived. Archive the product, or move it to an active category.",
    });
  }
}

async function freeSlug(base: string, db: Database): Promise<string> {
  const root = base || "product";
  if (!(await repo.slugExists(root, db))) return root;
  for (let i = 2; i <= 50; i++) {
    const candidate = `${root}-${i}`;
    if (!(await repo.slugExists(candidate, db))) return candidate;
  }
  return `${root}-${randomBytes(4).toString("hex")}`;
}

/** Delete a previously uploaded file; never touches seed/external images. */
async function deleteUploaded(url: string | null | undefined, storage: StorageAdapter) {
  if (!url || !url.startsWith(UPLOAD_PREFIX)) return;
  try {
    await storage.delete(url.slice(UPLOAD_PREFIX.length));
  } catch (err) {
    console.error("[products] could not delete old image", err);
  }
}

export async function createProduct(
  actor: AppUser,
  raw: unknown,
  image: File | null,
  deps: ProductDeps = {},
): Promise<{ product: AdminProduct }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const input = parseInput(productInputSchema, raw);

  // Validate the upload before touching storage or the DB.
  const file = image ? await validateImageUpload(image) : null;

  let slug: string;
  if (input.slug) {
    if (await repo.slugExists(input.slug, db)) {
      throw new ValidationError(undefined, { slug: SLUG_TAKEN });
    }
    slug = input.slug;
  } else {
    slug = await freeSlug(slugify(input.name), db);
  }

  const storage = deps.storage ?? getStorage();
  const saved = file ? await storage.save(file) : null;
  try {
    const created = await db.transaction(async (tx) => {
      await assertAssignableCategory(tx, input.categoryId);
      return repo.insert(
        {
          slug,
          name: input.name,
          description: input.description ?? null,
          categoryId: input.categoryId,
          stock: input.stock,
          amount: input.amount,
          status: input.status,
          image: saved?.url ?? null,
        },
        tx,
      );
    });
    const row = await repo.findDetailedById(created.id, db);
    return { product: toAdminProduct(row!) };
  } catch (err) {
    if (saved) await storage.delete(saved.path).catch(() => undefined);
    if (repo.isUniqueViolation(err)) throw new ValidationError(undefined, { slug: SLUG_TAKEN });
    throw err;
  }
}

export async function updateProduct(
  actor: AppUser,
  id: string,
  raw: unknown,
  image: File | null,
  deps: ProductDeps = {},
): Promise<{ product: AdminProduct; previousSlug: string }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const existing = await repo.findById(id, db);
  if (!existing) throw new NotFoundError("That product no longer exists.");

  const input = parseInput(productInputSchema, raw);
  const file = image ? await validateImageUpload(image) : null;

  const slug = input.slug ?? existing.slug;
  if (slug !== existing.slug && (await repo.slugExists(slug, db))) {
    throw new ValidationError(undefined, { slug: SLUG_TAKEN });
  }

  // Optimistic concurrency on stock: orders can change stock while the form is
  // open, so a stale value must never overwrite it. If the admin did not change
  // stock, the column is left alone; if they did, the stock they loaded must
  // still be current. One UPDATE statement, so a conflict saves nothing at all.
  // Callers that send no expectedStock keep the old behaviour.
  const expectedStock = parseExpectedStock(raw);
  const stockUntouched = expectedStock !== undefined && input.stock === expectedStock;
  const checkStock = expectedStock !== undefined && !stockUntouched;

  const storage = deps.storage ?? getStorage();
  const saved = file ? await storage.save(file) : null;
  let row: repo.ProductRecord | null;
  try {
    const values = {
      slug,
      name: input.name,
      description: input.description ?? null,
      categoryId: input.categoryId,
      amount: input.amount,
      status: input.status,
      ...(stockUntouched ? {} : { stock: input.stock }),
      // Keep the existing image unless a new one was uploaded.
      ...(saved ? { image: saved.url } : {}),
    };
    row = await db.transaction(async (tx) => {
      await assertAssignableCategory(tx, input.categoryId, existing.categoryId, input.status);
      return checkStock
        ? repo.updateByIdIfStock(id, values, expectedStock, tx)
        : repo.updateById(id, values, tx);
    });
  } catch (err) {
    if (saved) await storage.delete(saved.path).catch(() => undefined);
    if (repo.isUniqueViolation(err)) throw new ValidationError(undefined, { slug: SLUG_TAKEN });
    throw err;
  }
  if (!row) {
    if (saved) await storage.delete(saved.path).catch(() => undefined);
    const current = await repo.findById(id, db);
    if (current && checkStock) {
      const msg = `Stock changed to ${current.stock} since you opened this form — review and save again.`;
      throw new ValidationError(msg, { stock: msg });
    }
    throw new NotFoundError("That product no longer exists.");
  }
  // Only after the DB update succeeded: remove the replaced upload.
  if (saved) await deleteUploaded(existing.image, storage);
  const detailed = await repo.findDetailedById(row.id, db);
  if (!detailed) throw new NotFoundError("That product no longer exists.");
  return { product: toAdminProduct(detailed), previousSlug: existing.slug };
}

/** Activate / deactivate / archive. Products are never hard-deleted (PROD-07). */
export async function setProductStatus(
  actor: AppUser,
  id: string,
  status: unknown,
  deps: ProductDeps = {},
): Promise<{ product: AdminProduct; previousSlug: string }> {
  assertAdminActor(actor);
  const db = deps.db ?? defaultDb;
  const parsed = productStatusSchema.safeParse(status);
  if (!parsed.success) throw new ValidationError("Choose a valid status.", { status: "Choose a valid status." });
  let row: repo.ProductRecord | null;
  if (parsed.data === "archived") {
    row = await repo.updateById(id, { status: parsed.data }, db);
  } else {
    // Un-archiving must not put a product into an archived category (CAT-06).
    // Share lock + status check in one transaction, so a concurrent archive
    // of the category cannot interleave.
    row = await db.transaction(async (tx) => {
      const current = await repo.findById(id, tx);
      if (!current) return null;
      const category = await categoryRepo.lockById(current.categoryId, "share", tx);
      if (category?.status === "archived") {
        const msg = `Its category "${category.name}" is archived. Reactivate the category or move the product first.`;
        throw new ValidationError(msg, { status: msg });
      }
      return repo.updateById(id, { status: parsed.data }, tx);
    });
  }
  if (!row) throw new NotFoundError("That product no longer exists.");
  const detailed = await repo.findDetailedById(row.id, db);
  if (!detailed) throw new NotFoundError("That product no longer exists.");
  return { product: toAdminProduct(detailed), previousSlug: row.slug };
}
