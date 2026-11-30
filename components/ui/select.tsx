"use client";

import { useId, type Ref, type SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { controlClasses, FormField, fieldAria } from "./form-field";

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  label?: string;
  error?: string;
  hint?: string;
  ref?: Ref<HTMLSelectElement>;
};

/** Native select; pass option elements as children. */
export function Select({
  label,
  error,
  hint,
  className,
  id,
  required,
  children,
  ref,
  ...rest
}: SelectProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <FormField id={fieldId} label={label} error={error} hint={hint} required={required}>
      <select
        ref={ref}
        id={fieldId}
        required={required}
        className={cn(controlClasses, "h-10 pr-8", className)}
        {...fieldAria(fieldId, error, hint)}
        {...rest}
      >
        {children}
      </select>
    </FormField>
  );
}
