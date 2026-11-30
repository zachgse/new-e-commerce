import Link from "next/link";
import { PackageSearch } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function OrderNotFound() {
  return (
    <EmptyState
      className="min-h-[50dvh]"
      icon={<PackageSearch className="size-12" strokeWidth={1.5} />}
      title="Order not found"
      description="We could not find that order. Check the link, or look it up with your order number and email."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/orders" className={buttonClasses()}>
            My orders
          </Link>
          <Link href="/orders/lookup" className={buttonClasses({ variant: "outline" })}>
            Find an order
          </Link>
        </div>
      }
    />
  );
}
