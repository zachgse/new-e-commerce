import Link from "next/link";
import { ShoppingBag } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function ProductNotFound() {
  return (
    <EmptyState
      className="min-h-[60dvh]"
      title="Product not found"
      description="This product does not exist or is no longer available."
      action={
        <Link href="/products" className={buttonClasses()}>
          <ShoppingBag aria-hidden className="size-4" />
          Browse products
        </Link>
      }
    />
  );
}
