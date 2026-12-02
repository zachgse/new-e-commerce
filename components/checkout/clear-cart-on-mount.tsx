"use client";

import { useEffect } from "react";
import { useCart } from "@/lib/cart/cart-provider";

/**
 * Safety net on the confirmation page: an order exists, so the lines that were
 * ordered leave the cart (covers returning from Stripe in a tab where the
 * checkout page did not remove them). Lines the customer left unticked stay.
 */
export function ClearCartOnMount({ productIds }: { productIds: string[] }) {
  const { removeMany } = useCart();
  const key = productIds.join(",");
  useEffect(() => {
    removeMany(key ? key.split(",") : []);
  }, [removeMany, key]);
  return null;
}
