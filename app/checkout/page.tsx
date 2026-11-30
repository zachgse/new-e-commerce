import { Suspense } from "react";
import type { Metadata } from "next";
import { CheckoutFlow, CheckoutSkeleton } from "@/components/checkout/checkout-flow";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { isStripeEnabled } from "@/features/payments";
import { getCurrentUser } from "@/lib/auth/session";
import { toCents } from "@/lib/domain/money";
import { getEnv } from "@/lib/env";

export const metadata: Metadata = {
  title: "Checkout",
  description: "Review your cart and place your order.",
};

/** Reads the session (request data), so it renders inside <Suspense>. */
async function Checkout() {
  const user = await getCurrentUser();
  const active = user && user.status === "active" ? user : null;
  const registered = Boolean(active && !active.isAnonymous);
  const name = registered && active ? active.name || `${active.firstName} ${active.lastName}`.trim() : "";
  return (
    <CheckoutFlow
      stripeEnabled={isStripeEnabled()}
      shippingFeeCents={toCents(getEnv().SHIPPING_FLAT_FEE)}
      hasSession={Boolean(active)}
      registered={registered}
      prefill={{
        email: registered && active ? active.email : "",
        name,
        phone: registered && active ? (active.phone ?? "") : "",
      }}
    />
  );
}

export default function CheckoutPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-8 sm:px-10">
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Checkout" }]} />
      <h1 className="mt-3 mb-6 text-3xl font-bold">Checkout</h1>
      <Suspense fallback={<CheckoutSkeleton />}>
        <Checkout />
      </Suspense>
    </div>
  );
}
