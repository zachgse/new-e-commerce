import "server-only";
import { revalidatePath, updateTag } from "next/cache";
import { db } from "@/lib/db/client";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { getPaymentProvider } from "@/features/payments";
import { getOrderById, getProductSlugsForOrder } from "./repositories/order-repository";

// Side effects that follow an order write (cache invalidation, expiring an open
// Stripe session). Shared by the order server actions and the admin assistant's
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

/** After a cancel: stop a still-open Stripe session so it can't be paid later. */
export async function afterCancel(
  orderId: string,
  result: { changed: boolean; stockRestored: boolean },
): Promise<void> {
  if (result.stockRestored) await invalidateStockCaches(orderId);
  if (result.changed) {
    const order = await getOrderById(db, orderId);
    if (order?.paymentMethod === "stripe" && order.paymentStatus === "unpaid" && order.stripeSessionId) {
      await getPaymentProvider()?.expireCheckoutSession(order.stripeSessionId);
    }
  }
  invalidateOrderPages(orderId);
}
