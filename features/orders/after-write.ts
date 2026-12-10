import "server-only";
import { revalidatePath, updateTag } from "next/cache";
import { db } from "@/lib/db/client";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { getProductSlugsForOrder } from "./repositories/order-repository";

// Side effects that follow an order write (cache invalidation). Shared by the order server actions and the admin assistant's
// confirm action. Call only from a server action (updateTag requires one).

/** Stock changed: expire catalog caches so the storefront shows real stock. */
export async function invalidateStockCaches(orderId: string): Promise<void> {
  const slugs = await getProductSlugsForOrder(db, orderId);
  updateTag(productsTag);
  updateTag(categoriesTag);
  for (const slug of slugs) updateTag(productTag(slug));
}

export function invalidateOrderPages(orderId: string): void {
  revalidatePath("/orders");
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
}

/**
 * After a cancel: expire the catalog caches if stock came back and refresh order
 * pages. Maya has no API to cancel an unpaid checkout, so there is nothing to
 * expire at the provider; a late payment is caught by reconcileMayaPayment and
 * flagged on the order for an admin refund.
 */
export async function afterCancel(
  orderId: string,
  result: { changed: boolean; stockRestored: boolean },
): Promise<void> {
  if (result.stockRestored) await invalidateStockCaches(orderId);
  invalidateOrderPages(orderId);
}
