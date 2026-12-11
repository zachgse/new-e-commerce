"use client";

import { ShoppingCart } from "lucide-react";
import { useCart } from "@/lib/cart/cart-provider";

/** Header button that opens the cart drawer and shows the item count. */
export function CartButton() {
  const { count, open: openCart } = useCart();
  return (
    <button
      type="button"
      onClick={openCart}
      aria-label={count > 0 ? `Open cart, ${count} items` : "Open cart"}
      className="relative inline-flex size-10 items-center justify-center rounded-md hover:bg-black/10"
    >
      <ShoppingCart aria-hidden className="size-5" />
      {count > 0 ? (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 flex min-w-5 items-center justify-center rounded-full bg-brand px-1 text-xs font-semibold text-white ring-2 ring-white"
        >
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </button>
  );
}
