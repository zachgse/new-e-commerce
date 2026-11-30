import Link from "next/link";
import { AddToCartButton } from "@/components/cart/add-to-cart-button";
import { Badge } from "@/components/ui/badge";
import type { CatalogProduct } from "@/features/products/types";
import { formatMoney } from "@/lib/domain/money";
import { cn } from "@/lib/utils/cn";
import { ProductImage } from "./product-image";

const LOW_STOCK = 5;

export function StockIndicator({ stock }: { stock: number }) {
  if (stock <= 0) return <Badge tone="danger">Out of stock</Badge>;
  if (stock <= LOW_STOCK) return <Badge tone="warning">Only {stock} left</Badge>;
  return <Badge tone="success">In stock</Badge>;
}

/**
 * Borderless product card. `showActions` adds the stock indicator and the
 * add-to-cart button (listing/related); the homepage uses the compact form.
 */
export function ProductCard({
  product,
  showActions = true,
  priority,
  className,
}: {
  product: CatalogProduct;
  showActions?: boolean;
  priority?: boolean;
  className?: string;
}) {
  return (
    <article className={cn("group flex flex-col gap-3", className)}>
      <Link href={`/products/${product.slug}`} className="flex flex-col gap-3 rounded-md">
        <ProductImage
          src={product.image}
          alt={product.name}
          priority={priority}
          sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
          className={cn(
            "rounded-md [&_img]:transition-transform [&_img]:duration-300 group-hover:[&_img]:scale-105",
            !product.inStock && "opacity-60",
          )}
        />
        <div className="flex flex-col gap-1">
          <h3 className="line-clamp-2 text-sm font-medium text-black group-hover:text-brand sm:text-base">
            {product.name}
          </h3>
          <p className="text-sm font-semibold text-brand sm:text-base">
            {formatMoney(product.priceCents)}
          </p>
        </div>
      </Link>
      {showActions ? (
        <div className="mt-auto flex flex-col items-start gap-2">
          <StockIndicator stock={product.stock} />
          <AddToCartButton
            size="sm"
            className="w-full"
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
      ) : null}
    </article>
  );
}
