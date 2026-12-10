import { PackageSearch } from "lucide-react";
import { TrackOrderForm } from "@/components/home/track-order-form";
import { EmptyState } from "@/components/ui/empty-state";

export default function TrackOrderNotFound() {
  return (
    <div className="flex min-h-[50dvh] flex-col items-center justify-center pb-12">
      <EmptyState
        className="pb-6"
        icon={<PackageSearch className="size-12" strokeWidth={1.5} />}
        title="Order not found"
        description="We could not find an order with that number. Check it and try again."
      />
      <TrackOrderForm />
    </div>
  );
}
