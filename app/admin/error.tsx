"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";

export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Logged for debugging only; the UI never shows details (NFR-09).
    console.error(error);
  }, [error]);

  return (
    <ErrorState
      className="min-h-[40dvh]"
      title="This admin page could not load"
      message="Something went wrong. Please try again."
      onRetry={retry}
      action={
        <Link href="/admin" className={buttonClasses({ variant: "outline" })}>
          Back to dashboard
        </Link>
      }
    />
  );
}
