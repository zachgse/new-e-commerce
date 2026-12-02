"use client";

import { useCallback, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalDate } from "@/components/ui/local-date";
import { Modal } from "@/components/ui/modal";
import { ProductForm } from "@/components/admin/product-form";
import { ProductStatusBadge, StockBadge } from "@/components/admin/status-badges";
import { formatPHP } from "@/lib/utils/format";
import type { AdminProduct } from "@/features/products/admin/types";
import type { CategoryOption } from "@/features/categories/types";

/**
 * Create / edit modal for /admin/products. Open state is owned by the table
 * client component (it mounts this only while a modal is requested); `onClose`
 * tells the parent to unmount it and sync the URL. Saving closes the modal and
 * refreshes server data without remounting the table.
 */
export function ProductFormModal({
  product,
  categories,
  onClose,
}: {
  /** Present for edit, absent for create. */
  product?: AdminProduct;
  categories: CategoryOption[];
  onClose: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const isEdit = Boolean(product);

  const close = useCallback(() => {
    setOpen(false);
    onClose();
  }, [onClose]);

  function requestClose() {
    if (pending) return;
    close();
  }

  const onSaved = useCallback(() => {
    close();
    router.refresh();
  }, [close, router]);

  return (
    <Modal
      open={open}
      onClose={requestClose}
      size="lg"
      title={isEdit ? "Edit product" : "New product"}
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={requestClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            loading={pending}
            icon={<Save aria-hidden className="size-4" />}
          >
            {isEdit ? "Save changes" : "Create product"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {product ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
            <ProductStatusBadge status={product.status} />
            <span>{formatPHP(product.priceCents)}</span>
            <span className="inline-flex items-center gap-1.5">
              {product.stock} in stock
              <StockBadge stock={product.stock} />
            </span>
            <span>
              Created <LocalDate value={product.createdAt} withTime />
            </span>
            <span>
              Updated <LocalDate value={product.updatedAt} withTime />
            </span>
            {product.status === "active" ? (
              <Link
                href={`/products/${product.slug}`}
                className="inline-flex items-center gap-1 text-brand hover:underline"
              >
                <ExternalLink aria-hidden className="size-3.5" />
                View in store
              </Link>
            ) : null}
          </div>
        ) : null}
        <ProductForm
          key={product ? `${product.id}:${product.updatedAt}` : "new"}
          id={formId}
          product={product}
          categories={categories}
          onSaved={onSaved}
          onPendingChange={setPending}
        />
      </div>
    </Modal>
  );
}
