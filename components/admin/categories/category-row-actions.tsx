"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, Ellipsis, Eye, EyeOff, Pencil, RotateCcw } from "lucide-react";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import type { CategoryStatus } from "@/lib/domain/constants";
import { changeCategoryStatusAction } from "@/features/categories/actions";

type Pending = { status: CategoryStatus; title: string; description: string; label: string } | null;

/**
 * Ellipsis menu: edit + activate/deactivate + archive (with confirmation). No
 * hard delete. The server blocks archiving while products still use the
 * category and the error is shown as a toast.
 */
export function CategoryRowActions({
  id,
  name,
  status,
  productCount,
  onEdit,
}: {
  id: string;
  name: string;
  status: CategoryStatus;
  productCount: number;
  onEdit: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<Pending>(null);

  function run(next: CategoryStatus) {
    startTransition(async () => {
      const result = await changeCategoryStatusAction(id, next);
      if (result.ok) {
        toast.success(`"${name}" is now ${next}.`);
        router.refresh();
      } else {
        toast.error(result.fieldErrors?.status ?? result.error);
      }
      setConfirm(null);
    });
  }

  const hidden =
    productCount > 0
      ? `Its ${productCount} ${productCount === 1 ? "product" : "products"} will be hidden from the store until it is active again.`
      : "It will not be offered in the store or when creating products.";

  return (
    <div className="flex items-center justify-end">
      <DropdownMenu
        label={`Actions for ${name}`}
        icon={<Ellipsis aria-hidden className="size-4" />}
        loading={isPending && confirm === null}
      >
        <DropdownMenuItem icon={<Pencil aria-hidden className="size-4" />} onSelect={onEdit}>
          Edit
        </DropdownMenuItem>
        {status === "active" ? (
          <DropdownMenuItem
            disabled={isPending}
            icon={<EyeOff aria-hidden className="size-4" />}
            onSelect={() =>
              setConfirm({
                status: "inactive",
                title: "Deactivate category?",
                description: `"${name}" will be hidden from the store. ${hidden}`,
                label: "Deactivate",
              })
            }
          >
            Deactivate
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={isPending}
            icon={status === "archived" ? <RotateCcw aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
            onSelect={() => run("active")}
          >
            {status === "archived" ? "Restore" : "Activate"}
          </DropdownMenuItem>
        )}
        {status !== "archived" ? (
          <DropdownMenuItem
            destructive
            disabled={isPending}
            icon={<Archive aria-hidden className="size-4" />}
            onSelect={() =>
              setConfirm({
                status: "archived",
                title: "Archive category?",
                description: `"${name}" will be hidden from the store and from product forms. Archiving is blocked while products still use it. You can restore it later.`,
                label: "Archive",
              })
            }
          >
            Archive
          </DropdownMenuItem>
        ) : null}
      </DropdownMenu>
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        confirmLabel={confirm?.label ?? "Confirm"}
        loading={isPending}
        confirmIcon={<Archive aria-hidden className="size-4" />}
        onConfirm={() => confirm && run(confirm.status)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
