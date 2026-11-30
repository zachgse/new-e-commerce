import { Check } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export const CHECKOUT_STEPS = ["Cart", "Details", "Payment", "Review"] as const;

/** Progress indicator. `current` is 1-based. */
export function CheckoutSteps({ current }: { current: number }) {
  return (
    <nav aria-label="Checkout progress">
      <ol className="flex items-center gap-2 text-sm">
        {CHECKOUT_STEPS.map((label, i) => {
          const n = i + 1;
          const done = n < current;
          const active = n === current;
          return (
            <li
              key={label}
              aria-current={active ? "step" : undefined}
              className="flex flex-1 items-center gap-2 last:flex-none"
            >
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                  done && "border-brand bg-brand text-white",
                  active && "border-brand text-brand",
                  !done && !active && "border-line text-ink-muted",
                )}
              >
                {done ? <Check aria-hidden className="size-4" /> : n}
              </span>
              <span
                className={cn(
                  "hidden sm:inline",
                  active ? "font-semibold text-black" : "text-ink-muted",
                )}
              >
                {label}
                {done ? <span className="sr-only"> (completed)</span> : null}
              </span>
              {n < CHECKOUT_STEPS.length ? (
                <span aria-hidden className={cn("h-px flex-1", done ? "bg-brand" : "bg-line")} />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
