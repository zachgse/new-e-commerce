"use client";

import { useId, type InputHTMLAttributes, type Ref } from "react";
import { cn } from "@/lib/utils/cn";
import { controlClasses, FormField, fieldAria } from "./form-field";

export type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  error?: string;
  hint?: string;
  ref?: Ref<HTMLInputElement>;
};

export function Input({
  label,
  error,
  hint,
  className,
  id,
  required,
  ref,
  ...rest
}: InputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <FormField id={inputId} label={label} error={error} hint={hint} required={required}>
      <input
        ref={ref}
        id={inputId}
        required={required}
        className={cn(controlClasses, "h-10", className)}
        {...fieldAria(inputId, error, hint)}
        {...rest}
      />
    </FormField>
  );
}
