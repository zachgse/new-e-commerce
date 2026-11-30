import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductGallery } from "@/components/products/product-gallery";
import { ProductGrid, ProductGridSkeleton } from "@/components/products/product-grid";
import { StockIndicator } from "@/components/products/product-card";
import { PurchasePanel } from "@/components/products/purchase-panel";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import {
  getProductBySlug,
  getRelatedProducts,
} from "@/features/products/services/catalog-service";
import type { CatalogProduct } from "@/features/products/types";
import { formatMoney } from "@/lib/domain/money";
import { ProductDetailSkeleton } from "./loading";

export async function generateMetadata({
  params,
}: PageProps<"/products/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return { title: "Product not found" };
  return {
    title: product.name,
    description: product.description?.slice(0, 160) ?? `Buy ${product.name} on Pasabuy.`,
    openGraph: product.image ? { images: [product.image] } : undefined,
  };
}

async function Related({ product }: { product: CatalogProduct }) {
  const related = await getRelatedProducts(product, 4);
  if (related.length === 0) return null;
  return (
    <section aria-labelledby="related-heading" className="mt-16">
      <h2 id="related-heading" className="mb-6 text-2xl font-bold">
        Related products
      </h2>
      <ProductGrid products={related} />
    </section>
  );
}

async function Detail({ params }: { params: PageProps<"/products/[slug]">["params"] }) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  // Inactive, archived, and missing products are all "not found" (PROD-09).
  if (!product) notFound();

  return (
    <>
      <Breadcrumb
        items={[
          { label: "Home", href: "/" },
          { label: "Products", href: "/products" },
          {
            label: product.category,
            href: `/products?category=${encodeURIComponent(product.category)}`,
          },
          { label: product.name },
        ]}
      />
      <div className="mt-6 grid gap-8 md:grid-cols-2 lg:gap-12">
        <ProductGallery images={product.image ? [product.image] : []} name={product.name} />
        <div className="flex flex-col gap-4">
          <p className="text-sm font-medium tracking-wide text-brand uppercase">
            {product.category}
          </p>
          <h1 className="text-3xl font-bold">{product.name}</h1>
          <p className="text-2xl font-semibold text-brand">{formatMoney(product.priceCents)}</p>
          <div className="flex items-center gap-2">
            <StockIndicator stock={product.stock} />
            <span className="text-sm text-ink-muted">
              {product.inStock ? `${product.stock} available` : "Currently unavailable"}
            </span>
          </div>
          <PurchasePanel product={product} />
          {product.description ? (
            <div className="mt-4 border-t border-line pt-4">
              <h2 className="mb-2 text-lg font-semibold">Description</h2>
              <p className="whitespace-pre-line text-ink-muted">{product.description}</p>
            </div>
          ) : null}
        </div>
      </div>
      <Suspense fallback={<ProductGridSkeleton count={4} className="mt-16" />}>
        <Related product={product} />
      </Suspense>
    </>
  );
}

export default function ProductPage(props: PageProps<"/products/[slug]">) {
  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-8 sm:px-10">
      <Suspense fallback={<ProductDetailSkeleton />}>
        <Detail params={props.params} />
      </Suspense>
    </div>
  );
}
