import { CheckoutSkeleton } from "@/components/checkout/checkout-flow";

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8 sm:px-10">
      <CheckoutSkeleton />
    </div>
  );
}
