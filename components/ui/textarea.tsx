"use client";

import { useId, type Ref, type TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils/cn";
import { controlClasses, FormField, fieldAria } from "./form-field";

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label?: string;
  error?: string;
  hint?: string;
  ref?: Ref<HTMLTextAreaElement>;
};

export function Textarea({
  label,
  error,
  hint,
  className,
  id,
  required,
  rows = 4,
  ref,
  ...rest
}: TextareaProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <FormField id={fieldId} label={label} error={error} hint={hint} required={required}>
      <textarea
        ref={ref}
        id={fieldId}
        rows={rows}
        required={required}
        className={cn(controlClasses, "py-2", className)}
        {...fieldAria(fieldId, error, hint)}
        {...rest}
      />
    </FormField>
  );
}
