"use client";

import { useEffect } from "react";
import { useCart } from "@/lib/cart/cart-provider";

/**
 * Safety net on the confirmation page: an order exists, so the cart is emptied
 * (covers returning from Stripe in a tab where the checkout page did not clear it).
 */
export function ClearCartOnMount() {
  const { clear } = useCart();
  useEffect(() => {
    clear();
  }, [clear]);
  return null;
}
