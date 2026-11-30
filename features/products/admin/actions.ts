"use server";

import { updateTag } from "next/cache";
import { UUID_RE } from "@/lib/utils/uuid";
import type { ActionResult } from "@/lib/actions";
import { runAction } from "@/lib/actions/run-action";
import { requireAdmin } from "@/lib/auth/session";
import { NotFoundError } from "@/lib/errors";
import { categoriesTag, productsTag, productTag } from "../cache";
import { productImageFromFormData, productValuesFromFormData } from "./schemas";
import { createProduct, setProductStatus, updateProduct } from "./service";

// Server actions for admin product writes. Each one: requireAdmin() first
// (AUTH-05), validates server-side in the service, then expires the storefront
// caches. updateTag gives read-your-own-writes for the admin's next view.


function expireProductCaches(...slugs: string[]) {
  updateTag(productsTag);
  updateTag(categoriesTag);
  for (const slug of new Set(slugs)) updateTag(productTag(slug));
}

export type ProductWriteResult = { id: string; slug: string };

export async function createProductAction(formData: FormData): Promise<ActionResult<ProductWriteResult>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    const { product } = await createProduct(
      actor,
      productValuesFromFormData(formData),
      productImageFromFormData(formData),
    );
    expireProductCaches(product.slug);
    return { id: product.id, slug: product.slug };
  });
}

export async function updateProductAction(
  id: string,
  formData: FormData,
): Promise<ActionResult<ProductWriteResult>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    if (typeof id !== "string" || !UUID_RE.test(id)) throw new NotFoundError("That product no longer exists.");
    const { product, previousSlug } = await updateProduct(
      actor,
      id,
      productValuesFromFormData(formData),
      productImageFromFormData(formData),
    );
    expireProductCaches(previousSlug, product.slug);
    return { id: product.id, slug: product.slug };
  });
}

export async function changeProductStatusAction(
  id: string,
  status: string,
): Promise<ActionResult<{ id: string; status: string }>> {
  return runAction(async () => {
    const actor = await requireAdmin();
    if (typeof id !== "string" || !UUID_RE.test(id)) throw new NotFoundError("That product no longer exists.");
    const { product, previousSlug } = await setProductStatus(actor, id, status);
    expireProductCaches(previousSlug, product.slug);
    return { id: product.id, status: product.status };
  });
}
