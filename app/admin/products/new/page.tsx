import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ProductForm } from "@/components/admin/product-form";
import { Skeleton } from "@/components/ui/skeleton";
import { requireAdminPage } from "@/lib/auth/session";
import { listAdminCategories } from "@/features/products/admin/service";

export const metadata: Metadata = { title: "New product" };

async function NewProductForm() {
  const admin = await requireAdminPage("/admin/products/new");
  const categories = await listAdminCategories(admin);
  return <ProductForm categories={categories} />;
}

export default function NewProductPage() {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link href="/admin/products" className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-brand">
          <ArrowLeft aria-hidden className="size-4" />
          Back to products
        </Link>
        <h1 className="mt-2 text-2xl font-bold">New product</h1>
      </div>
      <Suspense fallback={<Skeleton className="h-[32rem] w-full max-w-3xl" />}>
        <NewProductForm />
      </Suspense>
    </div>
  );
}
