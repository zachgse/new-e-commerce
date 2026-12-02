"use client";

import { useEffect, useRef, type InputHTMLAttributes } from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  /** Partially selected; shown with a dash and exposed through the native indeterminate state. */
  indeterminate?: boolean;
};

/** Native checkbox (keyboard and screen reader friendly) styled with the brand tokens. */
export function Checkbox({ indeterminate = false, className, checked, ...rest }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <span className={cn("relative inline-flex size-5 shrink-0", className)}>
      <input
        ref={ref}
        type="checkbox"
        checked={checked}
        className="peer size-5 cursor-pointer appearance-none rounded border border-brand bg-white checked:bg-brand indeterminate:bg-brand disabled:cursor-not-allowed disabled:opacity-50"
        {...rest}
      />
      {indeterminate ? (
        <Minus
          aria-hidden
          strokeWidth={3}
          className="pointer-events-none absolute inset-0.5 size-4 text-white"
        />
      ) : (
        <Check
          aria-hidden
          strokeWidth={3}
          className="pointer-events-none absolute inset-0.5 hidden size-4 text-white peer-checked:block"
        />
      )}
    </span>
  );
}
