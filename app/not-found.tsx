import Link from "next/link";
import { Home, ShoppingBag } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function NotFound() {
  return (
    <EmptyState
      className="min-h-[60dvh]"
      title="Page not found"
      description="The page you are looking for does not exist or has moved."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/" className={buttonClasses()}>
            <Home aria-hidden className="size-4" />
            Go home
          </Link>
          <Link href="/products" className={buttonClasses({ variant: "outline" })}>
            <ShoppingBag aria-hidden className="size-4" />
            Browse products
          </Link>
        </div>
      }
    />
  );
}
