import { Suspense } from "react";
import { UUID_RE } from "@/lib/utils/uuid";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { LocalDate } from "@/components/ui/local-date";
import { ProductForm } from "@/components/admin/product-form";
import { ProductStatusBadge, StockBadge } from "@/components/admin/status-badges";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { formatPHP } from "@/lib/utils/format";
import { getAdminProduct, listAdminCategories } from "@/features/products/admin/service";

export const metadata: Metadata = { title: "Edit product" };


async function ProductDetail({ params }: { params: PageProps<"/admin/products/[id]">["params"] }) {
  const { id } = await params;
  const admin = await requireAdminPage(`/admin/products/${id}`);
  if (!UUID_RE.test(id)) notFound();
  const [product, categories] = await Promise.all([getAdminProduct(admin, id), listAdminCategories(admin)]);
  if (!product) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">{product.name}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
          <ProductStatusBadge status={product.status} />
          <span>{formatPHP(product.priceCents)}</span>
          <span className="inline-flex items-center gap-1.5">
            {product.stock} in stock
            <StockBadge stock={product.stock} />
          </span>
          <span>
            Created <LocalDate value={product.createdAt} withTime />
          </span>
          <span>
            Updated <LocalDate value={product.updatedAt} withTime />
          </span>
          {product.status === "active" ? (
            <Link
              href={`/products/${product.slug}`}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              <ExternalLink aria-hidden className="size-3.5" />
              View in store
            </Link>
          ) : null}
        </div>
      </div>
      <ProductForm key={product.updatedAt} product={product} categories={categories} />
    </div>
  );
}

export default function AdminProductDetailPage(props: PageProps<"/admin/products/[id]">) {
  return (
    <div className="flex flex-col gap-5">
      <Link href="/admin/products" className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-brand">
        <ArrowLeft aria-hidden className="size-4" />
        Back to products
      </Link>
      <Suspense fallback={<Skeleton className="h-[34rem] w-full max-w-3xl" />}>
        <ProductDetail params={props.params} />
      </Suspense>
    </div>
  );
}
