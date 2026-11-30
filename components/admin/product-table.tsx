import Image from "next/image";
import Link from "next/link";
import { ImageOff } from "lucide-react";
import { formatPHP } from "@/lib/utils/format";
import type { AdminProduct } from "@/features/products/admin/types";
import { LocalDate } from "@/components/ui/local-date";
import { ProductRowActions } from "./product-row-actions";
import { ProductStatusBadge, StockBadge } from "./status-badges";

export function ProductTable({ products }: { products: AdminProduct[] }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-208 border-collapse text-left text-sm">
        <caption className="sr-only">Products</caption>
        <thead className="bg-brand-50 text-xs tracking-wide text-ink-muted uppercase">
          <tr>
            <th scope="col" className="w-16 px-3 py-2.5 font-medium">
              <span className="sr-only">Image</span>
            </th>
            <th scope="col" className="px-3 py-2.5 font-medium">Name</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Category</th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">Price</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Stock</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
            <th scope="col" className="px-3 py-2.5 font-medium">Updated</th>
            <th scope="col" className="px-3 py-2.5 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {products.map((p) => (
            <tr key={p.id} className="align-middle">
              <td className="px-3 py-2">
                <div className="relative size-12 overflow-hidden rounded-md bg-brand-50">
                  {p.image ? (
                    <Image src={p.image} alt="" fill sizes="48px" className="object-cover" />
                  ) : (
                    <div className="flex size-full items-center justify-center text-brand-300">
                      <ImageOff aria-hidden className="size-5" strokeWidth={1.5} />
                      <span className="sr-only">No image</span>
                    </div>
                  )}
                </div>
              </td>
              <td className="max-w-64 px-3 py-2">
                <Link href={`/admin/products/${p.id}`} className="font-medium hover:text-brand hover:underline">
                  {p.name}
                </Link>
                <p className="truncate text-xs text-ink-muted">/{p.slug}</p>
              </td>
              <td className="px-3 py-2">{p.category}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{formatPHP(p.priceCents)}</td>
              <td className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="tabular-nums">{p.stock}</span>
                  <StockBadge stock={p.stock} />
                </div>
              </td>
              <td className="px-3 py-2">
                <ProductStatusBadge status={p.status} />
              </td>
              <td className="px-3 py-2 whitespace-nowrap text-ink-muted">
                <LocalDate value={p.updatedAt} />
              </td>
              <td className="px-3 py-2">
                <ProductRowActions id={p.id} name={p.name} status={p.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
