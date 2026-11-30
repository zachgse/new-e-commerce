"use client";

import { ShoppingCart } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { useCart } from "@/lib/cart/cart-provider";
import type { CartItemInput } from "@/lib/cart/types";

/**
 * Adds a product to the (display-only) client cart and toasts.
 * Pass `maxQuantity` = current stock so the UI can clamp; the server
 * re-validates stock and prices at checkout (ORD-13).
 */
export function AddToCartButton({
  item,
  quantity = 1,
  openCartOnAdd = false,
  disabled,
  size,
  variant,
  className,
  children = "Add to cart",
}: {
  item: CartItemInput;
  quantity?: number;
  openCartOnAdd?: boolean;
} & Pick<ButtonProps, "disabled" | "size" | "variant" | "className" | "children">) {
  const { add, open } = useCart();
  const soldOut = item.maxQuantity !== undefined && item.maxQuantity <= 0;

  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      disabled={disabled || soldOut}
      icon={<ShoppingCart aria-hidden className="size-4" />}
      onClick={() => {
        const result = add(item, quantity);
        if (result.quantity === 0) {
          toast.error(`${item.name} is out of stock.`);
          return;
        }
        if (result.clamped) {
          toast.warning(`Only ${result.quantity} of ${item.name} available. Cart updated.`);
        } else {
          toast.success(`${item.name} added to cart.`);
        }
        if (openCartOnAdd) open();
      }}
    >
      {soldOut ? "Out of stock" : children}
    </Button>
  );
}
