import type { ReactNode } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { Button } from "./button";

/**
 * Safe error message block. Never pass stack traces or raw error text (NFR-09).
 * Not marked "use client": `onRetry` is only usable from client components.
 */
export function ErrorState({
  title = "Something went wrong",
  message = "We could not complete that. Please try again.",
  onRetry,
  retryLabel = "Try again",
  action,
  className,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  /** Extra action (e.g. a link home). */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center gap-3 px-4 py-12 text-center",
        className,
      )}
    >
      <TriangleAlert aria-hidden className="size-12 text-danger" strokeWidth={1.5} />
      <h2 className="text-lg font-semibold text-black">{title}</h2>
      <p className="max-w-md text-sm text-ink-muted">{message}</p>
      {onRetry || action ? (
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {onRetry ? (
            <Button onClick={onRetry} icon={<RefreshCw className="size-4" />}>
              {retryLabel}
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  );
}
