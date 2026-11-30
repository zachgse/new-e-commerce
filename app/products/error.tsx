"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";

export default function ProductsError({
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
      title="We could not load products"
      message="Something went wrong while loading the catalog. Please try again."
      onRetry={retry}
      action={
        <Link href="/" className={buttonClasses({ variant: "outline" })}>
          Go home
        </Link>
      }
    />
  );
}
