"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormField, controlClasses, fieldAria } from "@/components/ui/form-field";
import { toast } from "@/components/ui/toaster";
import { PRODUCT_STATUSES } from "@/lib/domain/constants";
import { cn } from "@/lib/utils/cn";
import { createProductAction, updateProductAction } from "@/features/products/admin/actions";
import { productInputSchema, type ProductFormValues } from "@/features/products/admin/schemas";
import type { AdminProduct } from "@/features/products/admin/types";
import type { CategoryOption } from "@/features/categories/types";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = "image/jpeg,image/png,image/webp,image/avif";

type Errors = Partial<Record<keyof ProductFormValues | "image", string>>;

function initialValues(p?: AdminProduct): ProductFormValues {
  return {
    name: p?.name ?? "",
    slug: p?.slug ?? "",
    description: p?.description ?? "",
    categoryId: p?.categoryId ?? "",
    stock: p ? String(p.stock) : "0",
    amount: p?.amount ?? "",
    status: p?.status ?? "active",
  };
}

/**
 * Create / edit form. Pre-validates with the same zod schema the server uses;
 * the server result is authoritative (field errors are shown inline).
 */
export function ProductForm({
  id,
  product,
  categories,
  onSaved,
  onPendingChange,
}: {
  /** DOM id so a button outside the form (modal footer) can submit it. */
  id: string;
  product?: AdminProduct;
  /** Every category (any status); the form offers active ones plus the product's current one. */
  categories: CategoryOption[];
  /** Called after a successful save; the host closes the modal. */
  onSaved: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [values, setValues] = useState<ProductFormValues>(() => initialValues(product));
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageId = useId();
  const isEdit = Boolean(product);
  const categoryOptions = categories.filter((c) => c.status === "active" || c.id === product?.categoryId);

  useEffect(() => {
    onPendingChange?.(isPending);
  }, [isPending, onPendingChange]);

  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  const set = (key: keyof ProductFormValues) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  function clearPreview() {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    setPreview(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return clearPreview();
    if (file.size > MAX_IMAGE_BYTES) {
      clearPreview();
      setErrors((p) => ({ ...p, image: "Image must be 2 MB or smaller." }));
      return;
    }
    if (!IMAGE_TYPES.split(",").includes(file.type)) {
      clearPreview();
      setErrors((p) => ({ ...p, image: "Use a JPEG, PNG, WebP, or AVIF image." }));
      return;
    }
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    const url = URL.createObjectURL(file);
    previewRef.current = url;
    setPreview(url);
    setErrors((p) => ({ ...p, image: undefined }));
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending) return;
    setFormError(null);

    const parsed = productInputSchema.safeParse(values);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]) as keyof Errors;
        next[key] ??= issue.message;
      }
      setErrors((prev) => ({ image: prev.image, ...next }));
      return;
    }
    if (errors.image) return;

    const fd = new FormData();
    for (const [k, v] of Object.entries(values)) fd.set(k, v);
    // Optimistic concurrency: the stock this form was loaded with (read from
    // props, so it advances after router.refresh()).
    if (product) fd.set("expectedStock", String(product.stock));
    const file = fileRef.current?.files?.[0];
    if (file) fd.set("image", file);

    startTransition(async () => {
      const result = product
        ? await updateProductAction(product.id, fd)
        : await createProductAction(fd);
      if (result.ok) {
        toast.success(isEdit ? "Product updated." : "Product created.");
        clearPreview();
        onSaved();
        return;
      }
      // Stock changed under us: reload the product so expectedStock catches up
      // (typed values are kept); the admin can then review and save again.
      if (result.fieldErrors?.stock?.startsWith("Stock changed")) router.refresh();
      setErrors(result.fieldErrors ? (result.fieldErrors as Errors) : {});
      setFormError(result.fieldErrors ? "Please fix the highlighted fields." : result.error);
      if (!result.fieldErrors) toast.error(result.error);
    });
  }

  const shownImage = preview ?? product?.image ?? null;

  return (
    <form id={id} onSubmit={onSubmit} noValidate aria-busy={isPending} className="grid gap-5">
      {formError ? (
        <p role="alert" className="rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
          {formError}
        </p>
      ) : null}
      <fieldset disabled={isPending} className="grid gap-5 disabled:opacity-90">
        <legend className="sr-only">{isEdit ? "Edit product" : "New product"}</legend>

        <Input
          name="name"
          label="Name"
          required
          maxLength={255}
          value={values.name}
          onChange={set("name")}
          error={errors.name}
        />
        <Input
          name="slug"
          label="Slug"
          maxLength={200}
          value={values.slug}
          onChange={set("slug")}
          error={errors.slug}
          hint={
            isEdit
              ? "Part of the product URL. Changing it changes the storefront link."
              : "Optional. Leave blank to generate it from the name."
          }
        />
        <Textarea
          name="description"
          label="Description"
          rows={5}
          maxLength={5000}
          value={values.description}
          onChange={set("description")}
          error={errors.description}
        />

        <div className="grid gap-5 sm:grid-cols-2">
          <Select
            name="categoryId"
            label="Category"
            required
            value={values.categoryId}
            onChange={set("categoryId")}
            error={errors.categoryId}
            hint={
              categoryOptions.length === 0
                ? "No active categories yet. Create one under Categories first."
                : undefined
            }
          >
            <option value="">Select a category</option>
            {categoryOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.status === "active" ? c.name : `${c.name} (${c.status})`}
              </option>
            ))}
          </Select>
          <Select name="status" label="Status" required value={values.status} onChange={set("status")} error={errors.status}>
            {PRODUCT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s[0].toUpperCase() + s.slice(1)}
              </option>
            ))}
          </Select>
          <Input
            name="amount"
            label="Price (PHP)"
            required
            inputMode="decimal"
            placeholder="0.00"
            value={values.amount}
            onChange={set("amount")}
            error={errors.amount}
          />
          <Input
            name="stock"
            label="Stock"
            required
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={values.stock}
            onChange={set("stock")}
            error={errors.stock}
          />
        </div>

        <FormField
          id={imageId}
          label="Image"
          error={errors.image}
          hint="JPEG, PNG, WebP or AVIF, up to 2 MB. Leave empty to keep the current image."
        >
          <div className="flex flex-wrap items-start gap-4">
            <div className="relative size-28 shrink-0 overflow-hidden rounded-md border border-line bg-brand-50">
              {shownImage ? (
                <Image
                  src={shownImage}
                  alt={preview ? "Selected image preview" : "Current product image"}
                  fill
                  sizes="112px"
                  unoptimized={Boolean(preview)}
                  className="object-cover"
                />
              ) : (
                <div className="flex size-full items-center justify-center text-brand-300">
                  <ImagePlus aria-hidden className="size-8" strokeWidth={1.5} />
                  <span className="sr-only">No image selected</span>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <input
                ref={fileRef}
                id={imageId}
                name="image-file"
                type="file"
                accept={IMAGE_TYPES}
                onChange={onFile}
                className={cn(
                  controlClasses,
                  "h-10 cursor-pointer py-1.5 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-brand file:px-3 file:py-1 file:text-sm file:text-white",
                )}
                {...fieldAria(imageId, errors.image, "hint")}
              />
              {preview ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="self-start"
                  icon={<X aria-hidden className="size-4" />}
                  onClick={clearPreview}
                >
                  Remove selection
                </Button>
              ) : null}
            </div>
          </div>
        </FormField>
      </fieldset>

    </form>
  );
}
