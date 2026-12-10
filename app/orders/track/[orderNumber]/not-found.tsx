import Link from "next/link";
import { PackageSearch } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function TrackOrderNotFound() {
  return (
    <EmptyState
      className="min-h-[50dvh]"
      icon={<PackageSearch className="size-12" strokeWidth={1.5} />}
      title="Order not found"
      description="We could not find an order with that number. Check it and try again."
      action={
        <Link href="/#track-order" className={buttonClasses()}>
          Try another number
        </Link>
      }
    />
  );
}
