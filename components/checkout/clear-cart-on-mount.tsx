"use client";

import { useEffect } from "react";
import { useCart } from "@/lib/cart/cart-provider";
import { clearAttemptKey } from "./checkout-attempt";

/**
 * Safety net on the confirmation page: an order exists, so the lines that were
 * ordered leave the cart (covers returning from Maya in a tab where the
 * checkout page did not remove them). Lines the customer left unticked stay.
 */
export function ClearCartOnMount({ productIds }: { productIds: string[] }) {
  const { removeMany } = useCart();
  const key = productIds.join(",");
  useEffect(() => {
    removeMany(key ? key.split(",") : []);
    // The attempt produced an order: a new order of the same cart needs a new key.
    clearAttemptKey();
  }, [removeMany, key]);
  return null;
}

/** Order exists but the cart stays (e.g. sold out): only free the attempt key so a retry works. */
export function ClearAttemptKeyOnMount() {
  useEffect(() => {
    clearAttemptKey();
  }, []);
  return null;
}
