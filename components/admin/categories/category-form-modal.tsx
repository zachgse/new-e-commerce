"use client";

import { useCallback, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalDate } from "@/components/ui/local-date";
import { Modal } from "@/components/ui/modal";
import type { AdminCategory } from "@/features/categories/types";
import { CategoryStatusBadge } from "../status-badges";
import { CategoryForm } from "./category-form";

/**
 * Create / edit modal for /admin/categories. Open state is owned by the table
 * client component (it mounts this only while a modal is requested). Saving
 * closes the modal and refreshes server data without remounting the table.
 */
export function CategoryFormModal({
  category,
  onClose,
}: {
  /** Present for edit, absent for create. */
  category?: AdminCategory;
  onClose: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const isEdit = Boolean(category);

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
      size="md"
      title={isEdit ? "Edit category" : "New category"}
      footer={
        <>
          <Button variant="outline" disabled={pending} onClick={requestClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={pending} icon={<Save aria-hidden className="size-4" />}>
            {isEdit ? "Save changes" : "Create category"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {category ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
            <CategoryStatusBadge status={category.status} />
            <span>
              {category.productCount} {category.productCount === 1 ? "product" : "products"}
            </span>
            <span>
              Created <LocalDate value={category.createdAt} withTime />
            </span>
            <span>
              Updated <LocalDate value={category.updatedAt} withTime />
            </span>
          </div>
        ) : null}
        <CategoryForm
          key={category ? `${category.id}:${category.updatedAt}` : "new"}
          id={formId}
          category={category}
          onSaved={onSaved}
          onPendingChange={setPending}
        />
      </div>
    </Modal>
  );
}
