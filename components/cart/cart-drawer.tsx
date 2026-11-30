"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ImageIcon, ShoppingBag, Trash2 } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { useCart } from "@/lib/cart/cart-provider";
import type { CartItem } from "@/lib/cart/types";
import { formatPHP } from "@/lib/utils/format";
import { QuantityStepper } from "./quantity-stepper";

/** Cart contents. Prices shown are for display only; the server recalculates (ORD-13). */
export function CartDrawer() {
  const { items, subtotalCents, isOpen, close, setQuantity, remove } = useCart();
  const [pendingRemoval, setPendingRemoval] = useState<CartItem | null>(null);

  return (
    <>
      <Drawer
        open={isOpen}
        onClose={close}
        title="Your cart"
        footer={
          items.length > 0 ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between text-base font-semibold">
                <span>Subtotal</span>
                <span>{formatPHP(subtotalCents)}</span>
              </div>
              <p className="text-xs text-ink-muted">
                Shipping and final totals are confirmed at checkout.
              </p>
              <Link
                href="/checkout"
                onClick={close}
                className={buttonClasses({ size: "lg", className: "w-full" })}
              >
                <ShoppingBag aria-hidden className="size-4" />
                Checkout
              </Link>
            </div>
          ) : null
        }
      >
        {items.length === 0 ? (
          <EmptyState
            title="Your cart is empty"
            description="Add something you like and it will show up here."
            action={
              <Link href="/products" onClick={close} className={buttonClasses()}>
                <ShoppingBag aria-hidden className="size-4" />
                Browse products
              </Link>
            }
          />
        ) : (
          <ul className="divide-y divide-line px-5">
            {items.map((item) => (
              <li key={item.productId} className="flex gap-3 py-4">
                <Link
                  href={`/products/${item.slug}`}
                  onClick={close}
                  className="relative size-20 shrink-0 overflow-hidden rounded-md bg-brand-50"
                >
                  {item.image ? (
                    <Image
                      src={item.image}
                      alt=""
                      fill
                      sizes="80px"
                      className="object-cover"
                    />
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
                      onClick={close}
                      className="line-clamp-2 text-sm font-medium hover:underline"
                    >
                      {item.name}
                    </Link>
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => setPendingRemoval(item)}
                      className="-m-1 rounded-md p-1 text-ink-muted hover:bg-brand-50 hover:text-danger"
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </button>
                  </div>
                  <p className="text-sm text-ink-muted">{formatPHP(item.unitPriceCents)}</p>
                  <div className="flex items-center justify-between">
                    <QuantityStepper
                      value={item.quantity}
                      max={item.maxQuantity}
                      label={`Quantity of ${item.name}`}
                      onChange={(q) => setQuantity(item.productId, q)}
                    />
                    <span className="text-sm font-semibold">
                      {formatPHP(item.unitPriceCents * item.quantity)}
                    </span>
                  </div>
                  {item.maxQuantity !== undefined && item.quantity >= item.maxQuantity ? (
                    <p className="text-xs text-warning">Maximum available quantity reached.</p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Drawer>

      <ConfirmDialog
        open={pendingRemoval !== null}
        title="Remove item?"
        description={
          pendingRemoval ? `Remove ${pendingRemoval.name} from your cart?` : undefined
        }
        confirmLabel="Remove"
        confirmIcon={<Trash2 aria-hidden className="size-4" />}
        onCancel={() => setPendingRemoval(null)}
        onConfirm={() => {
          if (pendingRemoval) remove(pendingRemoval.productId);
          setPendingRemoval(null);
        }}
      />
    </>
  );
}
