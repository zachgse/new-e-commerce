import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { InstagramIcon } from "@/components/layout/social-icons";
import { CategorySlider } from "@/components/home/category-slider";
import { HeroCarousel, type HeroSlide } from "@/components/home/hero-carousel";
import { TrackOrderForm } from "@/components/home/track-order-form";
import { ProductGrid, ProductGridSkeleton } from "@/components/products/product-grid";
import { buttonClasses } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getCategories, getTrendingProducts } from "@/features/products/services/catalog-service";

const SLIDES: HeroSlide[] = [
  {
    image: "/brand/hero-1.svg",
    title: "Pasalubong, delivered to you",
    description: "Local favorites from across the islands, ordered in a few taps.",
    cta: { label: "Shop all products", href: "/products" },
  },
  {
    image: "/brand/hero-2.svg",
    title: "Fresh pantry staples",
    description: "Sauces, vinegars, and everyday essentials made the traditional way.",
    cta: { label: "Browse pantry", href: "/products?category=pantry" },
  },
  {
    image: "/brand/hero-3.svg",
    title: "Snacks worth sharing",
    description: "Crunchy, sweet, and made for the group chat and the road trip.",
    cta: { label: "Browse snacks", href: "/products?category=snacks" },
  },
  {
    image: "/brand/hero-4.svg",
    title: "Home and self-care",
    description: "Handwoven decor and natural body care with a story.",
    cta: { label: "Browse home", href: "/products?category=home" },
  },
];

async function Trending() {
  const products = await getTrendingProducts(8);
  return (
    <>
      <ProductGrid
        products={products}
        showActions={false}
        empty={<p className="py-8 text-center text-ink-muted">No products to show yet.</p>}
      />
      {products.length > 0 ? (
        <div className="mt-10 flex justify-center">
          <Link href="/products" className={buttonClasses({ size: "lg" })}>
            View all products
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </div>
      ) : null}
    </>
  );
}

async function Categories() {
  const categories = await getCategories();
  if (categories.length === 0) return null;
  return (
    <section aria-labelledby="categories-heading" className="mx-auto w-full max-w-6xl px-6 py-12 sm:px-10">
      <h2 id="categories-heading" className="mb-8 text-2xl font-bold">
        Shop by category
      </h2>
      <CategorySlider categories={categories} />
    </section>
  );
}

function CategoriesSkeleton() {
  return (
    <div role="status" aria-label="Loading categories" className="mx-auto grid w-full max-w-6xl grid-cols-2 gap-4 px-6 py-12 sm:grid-cols-3 sm:px-10 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="flex flex-col items-center gap-3">
          <Skeleton className="aspect-square w-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export default function Home() {
  return (
    <>
      <HeroCarousel slides={SLIDES} />

      <section aria-labelledby="trending-heading" className="mx-auto w-full max-w-6xl px-6 py-12 sm:px-10">
        <h2 id="trending-heading" className="mb-8 text-2xl font-bold">
          Trending products
        </h2>
        <Suspense fallback={<ProductGridSkeleton count={8} showActions={false} />}>
          <Trending />
        </Suspense>
      </section>

      <Suspense fallback={<CategoriesSkeleton />}>
        <Categories />
      </Suspense>

      <section aria-labelledby="instagram-heading" className="relative isolate flex h-64 w-full items-center justify-center overflow-hidden text-white sm:h-80">
        <Image src="/brand/instagram-banner.svg" alt="" fill sizes="100vw" className="-z-10 object-cover" />
        <div className="flex flex-col items-center gap-4 px-6 text-center">
          <h2 id="instagram-heading" className="text-3xl font-bold sm:text-4xl">
            Follow us on Instagram
          </h2>
          <a
            href="https://instagram.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-white px-6 font-medium text-brand hover:bg-brand-50"
          >
            <InstagramIcon aria-hidden className="size-4" />
            Visit our feed
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </section>

      <section id="track-order" aria-labelledby="track-heading" className="mx-auto w-full max-w-6xl scroll-mt-20 px-6 py-16 text-center sm:px-10">
        <h2 id="track-heading" className="text-2xl font-bold">
          Track your order
        </h2>
        <p className="mx-auto mt-2 mb-6 max-w-md text-ink-muted">
          Checked out as a guest? Enter your order number to see its status.
        </p>
        <TrackOrderForm />
      </section>
    </>
  );
}
