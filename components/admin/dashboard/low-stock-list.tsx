import Image from "next/image";
import Link from "next/link";
import { ImageOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { LowStockProduct } from "@/features/orders/services/order-reports";

export function LowStockList({ products }: { products: LowStockProduct[] }) {
  if (products.length === 0) {
    return <p className="text-sm text-ink-muted">All active products are well stocked.</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {products.map((p) => (
        <li key={p.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
          <span className="relative size-10 shrink-0 overflow-hidden rounded-md bg-brand-50">
            {p.image ? (
              <Image src={p.image} alt="" fill sizes="40px" className="object-cover" />
            ) : (
              <span className="flex size-full items-center justify-center text-brand-300">
                <ImageOff aria-hidden className="size-4" />
              </span>
            )}
          </span>
          <Link href={`/admin/products?edit=${p.id}`} className="min-w-0 flex-1 truncate text-sm font-medium hover:text-brand hover:underline">
            {p.name}
          </Link>
          <Badge tone={p.stock === 0 ? "danger" : "warning"}>
            {p.stock === 0 ? "Out of stock" : `${p.stock} left`}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
