"use client";

import { useEffect, useState, useTransition } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { CATEGORY_STATUSES } from "@/lib/domain/constants";
import { createCategoryAction, updateCategoryAction } from "@/features/categories/actions";
import { categoryInputSchema, type CategoryFormValues } from "@/features/categories/schemas";
import type { AdminCategory } from "@/features/categories/types";

type Errors = Partial<Record<keyof CategoryFormValues, string>>;

function initialValues(c?: AdminCategory): CategoryFormValues {
  return {
    name: c?.name ?? "",
    slug: c?.slug ?? "",
    description: c?.description ?? "",
    status: c?.status ?? "active",
  };
}

/**
 * Create / edit form. Pre-validates with the same zod schema the server uses;
 * the server result is authoritative (field errors are shown inline).
 */
export function CategoryForm({
  id,
  category,
  onSaved,
  onPendingChange,
}: {
  /** DOM id so a button outside the form (modal footer) can submit it. */
  id: string;
  category?: AdminCategory;
  /** Called after a successful save; the host closes the modal. */
  onSaved: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [values, setValues] = useState<CategoryFormValues>(() => initialValues(category));
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const isEdit = Boolean(category);

  useEffect(() => {
    onPendingChange?.(isPending);
  }, [isPending, onPendingChange]);

  const set = (key: keyof CategoryFormValues) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending) return;
    setFormError(null);

    const parsed = categoryInputSchema.safeParse(values);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]) as keyof Errors;
        next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }

    startTransition(async () => {
      const result = category
        ? await updateCategoryAction(category.id, values)
        : await createCategoryAction(values);
      if (result.ok) {
        toast.success(isEdit ? "Category updated." : "Category created.");
        onSaved();
        return;
      }
      setErrors(result.fieldErrors ? (result.fieldErrors as Errors) : {});
      setFormError(result.error);
      if (!result.fieldErrors) toast.error(result.error);
    });
  }

  return (
    <form id={id} onSubmit={onSubmit} noValidate aria-busy={isPending} className="grid gap-5">
      {formError ? (
        <p role="alert" className="rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
          {formError}
        </p>
      ) : null}
      <fieldset disabled={isPending} className="grid gap-5 disabled:opacity-90">
        <legend className="sr-only">{isEdit ? "Edit category" : "New category"}</legend>

        <Input
          name="name"
          label="Name"
          required
          maxLength={100}
          value={values.name}
          onChange={set("name")}
          error={errors.name}
        />
        <Input
          name="slug"
          label="Slug"
          maxLength={120}
          value={values.slug}
          onChange={set("slug")}
          error={errors.slug}
          hint={
            isEdit
              ? "Used in store links (/products?category=slug). Changing it breaks old links."
              : "Optional. Leave blank to generate it from the name."
          }
        />
        <Textarea
          name="description"
          label="Description"
          rows={3}
          maxLength={2000}
          value={values.description}
          onChange={set("description")}
          error={errors.description}
        />
        <Select
          name="status"
          label="Status"
          required
          value={values.status}
          onChange={set("status")}
          error={errors.status}
          hint="Inactive and archived categories (and their products) are hidden from the store. Archiving is blocked while products use the category."
        >
          {CATEGORY_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </Select>
      </fieldset>
    </form>
  );
}
