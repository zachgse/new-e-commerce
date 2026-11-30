import { cn } from "@/lib/utils/cn";

/** Placeholder block shown while data loads. Size it with className. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("animate-pulse rounded-md bg-brand-100", className)}
    />
  );
}
