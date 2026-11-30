"use client";

import { useState } from "react";
import { AddToCartButton } from "@/components/cart/add-to-cart-button";
import { QuantityStepper } from "@/components/cart/quantity-stepper";
import type { CatalogProduct } from "@/features/products/types";

/** Quantity selector clamped to stock + add to cart (display cart; server re-validates). */
export function PurchasePanel({ product }: { product: CatalogProduct }) {
  const [quantity, setQuantity] = useState(1);
  const max = Math.max(product.stock, 0);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <QuantityStepper
        value={quantity}
        onChange={(n) => setQuantity(Math.min(Math.max(1, n), Math.max(1, max)))}
        min={1}
        max={max}
        disabled={!product.inStock}
        label={`Quantity of ${product.name}`}
      />
      <AddToCartButton
        size="lg"
        quantity={quantity}
        openCartOnAdd
        disabled={!product.inStock}
        item={{
          productId: product.id,
          slug: product.slug,
          name: product.name,
          image: product.image,
          unitPriceCents: product.priceCents,
          maxQuantity: product.stock,
        }}
      />
    </div>
  );
}
