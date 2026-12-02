"use server";

import { updateTag } from "next/cache";
import { UUID_RE } from "@/lib/utils/uuid";
import type { ActionResult } from "@/lib/actions";
import { runAction } from "@/lib/actions/run-action";
import { requireAdmin } from "@/lib/auth/session";
import { NotFoundError } from "@/lib/errors";
import { categoriesTag, productsTag } from "@/features/products/cache";
import { createCategory, setCategoryStatus, updateCategory } from "./service";

// Server actions for admin category writes. Each one: requireAdmin() first
// (AUTH-05), validates server-side in the service, then expires the storefront
// caches. Every storefront product read carries productsTag (detail pages
// included), so expiring productsTag + categoriesTag covers a category name,
// slug or status change that affects product visibility.

function expireCategoryCaches() {
  updateTag(productsTag);
  updateTag(categoriesTag);
}

export type CategoryWriteResult = { id: string; slug: string };

export async function createCategoryAction(values: unknown): Promise<ActionResult<CategoryWriteResult>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    const { category } = await createCategory(actor, values);
    expireCategoryCaches();
    return { id: category.id, slug: category.slug };
  });
}

export async function updateCategoryAction(
  id: string,
  values: unknown,
): Promise<ActionResult<CategoryWriteResult>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    if (typeof id !== "string" || !UUID_RE.test(id)) throw new NotFoundError("That category no longer exists.");
    const { category } = await updateCategory(actor, id, values);
    expireCategoryCaches();
    return { id: category.id, slug: category.slug };
  });
}

export async function changeCategoryStatusAction(
  id: string,
  status: string,
): Promise<ActionResult<{ id: string; status: string }>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    if (typeof id !== "string" || !UUID_RE.test(id)) throw new NotFoundError("That category no longer exists.");
    const { category } = await setCategoryStatus(actor, id, status);
    expireCategoryCaches();
    return { id: category.id, status: category.status };
  });
}
