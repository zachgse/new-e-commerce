import type { Metadata } from "next";
import { LoginLink } from "@/components/auth/login-link";
import { LookupForm } from "@/components/orders/lookup-form";
import { Breadcrumb } from "@/components/ui/breadcrumb";

export const metadata: Metadata = {
  title: "Find an order",
  description: "Look up an order with its order number and email.",
};

export default function OrderLookupPage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-6 py-8 sm:px-10">
      <Breadcrumb
        items={[
          { label: "Home", href: "/" },
          { label: "My orders", href: "/orders" },
          { label: "Find an order" },
        ]}
      />
      <h1 className="mt-3 mb-2 text-3xl font-bold">Find an order</h1>
      <p className="mb-6 text-sm text-ink-muted">
        Checked out as a guest or on another device? Enter your order number and the email you used.
        Already signed in with Google or Facebook?{" "}
        <LoginLink next="/orders" className="cursor-pointer underline hover:text-brand">
          Sign in
        </LoginLink>{" "}
        to see all your orders.
      </p>
      <LookupForm />
    </div>
  );
}
