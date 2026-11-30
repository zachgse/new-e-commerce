import Link from "next/link";
import { ShoppingBag } from "lucide-react";
import { cn } from "@/lib/utils/cn";

/** Text wordmark linking home. */
export function Logo({ className }: { className?: string }) {
  return (
    <Link
      href="/"
      aria-label="Pasabuy home"
      className={cn("inline-flex items-center gap-2 text-xl font-bold tracking-tight", className)}
    >
      <ShoppingBag aria-hidden className="size-6" />
      Pasabuy
    </Link>
  );
}
