"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";

export default function CheckoutError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    // Logged for debugging only; the UI never shows details (NFR-09).
    console.error(error);
  }, [error]);

  return (
    <ErrorState
      className="min-h-[50dvh]"
      title="We could not load checkout"
      message="Something went wrong. Your cart is safe. Please try again."
      onRetry={retry}
      action={
        <Link href="/products" className={buttonClasses({ variant: "outline" })}>
          Back to products
        </Link>
      }
    />
  );
}
