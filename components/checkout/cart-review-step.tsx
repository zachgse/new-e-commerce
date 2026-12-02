"use client";

import Image from "next/image";
import Link from "next/link";
import { ImageIcon, ShoppingBag, ShoppingCart, Trash2 } from "lucide-react";
import { QuantityStepper } from "@/components/cart/quantity-stepper";
import { Button, buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { MAX_LINE_QUANTITY } from "@/features/orders/schemas";
import type { CartItem } from "@/lib/cart/types";
import { cn } from "@/lib/utils/cn";
import { formatPHP } from "@/lib/utils/format";

/** What the server told us about a line. */
export type LineLimit = { kind: "unavailable" } | { kind: "stock"; available: number };

export function lineProblem(item: CartItem, limit: LineLimit | undefined): string | null {
  if (!limit) return null;
  if (limit.kind === "unavailable" || limit.available === 0) {
    return "This item is no longer available. Remove it to continue.";
  }
  if (item.quantity > limit.available) {
    return `Only ${limit.available} left in stock. Lower the quantity to continue.`;
  }
  return null;
}

export function CartReviewStep({
  items,
  limits,
  disabled,
  onQuantity,
  onRemove,
  cartHasItems,
  onOpenCart,
}: {
  /** The lines being checked out (ticked in the cart). */
  items: readonly CartItem[];
  limits: Record<string, LineLimit>;
  disabled?: boolean;
  onQuantity: (productId: string, quantity: number) => void;
  onRemove: (item: CartItem) => void;
  /** The cart has lines, even if none are ticked. */
  cartHasItems: boolean;
  onOpenCart: () => void;
}) {
  if (items.length === 0 && cartHasItems) {
    return (
      <EmptyState
        title="No items selected"
        description="Tick the items you want to buy in your cart."
        icon={<ShoppingBag className="size-12" strokeWidth={1.5} />}
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button icon={<ShoppingCart aria-hidden className="size-4" />} onClick={onOpenCart}>
              Open cart
            </Button>
            <Link href="/products" className={buttonClasses({ variant: "outline" })}>
              <ShoppingBag aria-hidden className="size-4" />
              Browse products
            </Link>
          </div>
        }
      />
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        title="Your cart is empty"
        description="Add something you like and come back to check out."
        icon={<ShoppingBag className="size-12" strokeWidth={1.5} />}
        action={
          <Link href="/products" className={buttonClasses()}>
            <ShoppingBag aria-hidden className="size-4" />
            Browse products
          </Link>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {items.map((item) => {
          const limit = limits[item.productId];
          const problem = lineProblem(item, limit);
          const max = Math.min(
            MAX_LINE_QUANTITY,
            item.maxQuantity ?? MAX_LINE_QUANTITY,
            limit?.kind === "stock" ? Math.max(limit.available, 1) : MAX_LINE_QUANTITY,
          );
          return (
            <li
              key={item.productId}
              className={cn(
                "flex gap-3 rounded-md border p-3",
                problem ? "border-danger bg-red-50" : "border-line",
              )}
            >
              <Link
                href={`/products/${item.slug}`}
                className="relative size-20 shrink-0 overflow-hidden rounded-md bg-brand-50"
              >
                {item.image ? (
                  <Image src={item.image} alt="" fill sizes="80px" className="object-cover" />
                ) : (
                  <span className="flex size-full items-center justify-center text-brand-300">
                    <ImageIcon aria-hidden className="size-6" />
                  </span>
                )}
              </Link>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={`/products/${item.slug}`}
                    className="line-clamp-2 text-sm font-medium hover:underline"
                  >
                    {item.name}
                  </Link>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    disabled={disabled}
                    onClick={() => onRemove(item)}
                    className="-m-1 cursor-pointer rounded-md p-1 text-ink-muted hover:bg-brand-50 hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </button>
                </div>
                <p className="text-sm text-ink-muted">{formatPHP(item.unitPriceCents)}</p>
                <div className="flex items-center justify-between">
                  <QuantityStepper
                    value={item.quantity}
                    max={max}
                    disabled={disabled || limit?.kind === "unavailable"}
                    label={`Quantity of ${item.name}`}
                    onChange={(q) => onQuantity(item.productId, q)}
                  />
                  <span className="text-sm font-semibold">
                    {formatPHP(item.unitPriceCents * item.quantity)}
                  </span>
                </div>
                {problem ? (
                  <p role="alert" className="text-xs text-danger">
                    {problem}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
