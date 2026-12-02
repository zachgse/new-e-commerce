"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Archive, Ellipsis, Eye, EyeOff, Pencil, RotateCcw } from "lucide-react";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import type { ProductStatus } from "@/lib/domain/constants";
import { changeProductStatusAction } from "@/features/products/admin/actions";

type Pending = { status: ProductStatus; title: string; description: string; label: string } | null;

/** Ellipsis menu: edit + activate/deactivate + archive (with confirmation). No hard delete. */
export function ProductRowActions({
  id,
  name,
  status,
  onEdit,
}: {
  id: string;
  name: string;
  status: ProductStatus;
  onEdit: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<Pending>(null);

  function run(next: ProductStatus) {
    startTransition(async () => {
      const result = await changeProductStatusAction(id, next);
      if (result.ok) {
        toast.success(`"${name}" is now ${next}.`);
        setConfirm(null);
        router.refresh();
      } else {
        toast.error(result.error);
        setConfirm(null);
      }
    });
  }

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
                title: "Deactivate product?",
                description: `"${name}" will be hidden from the store and cannot be ordered until reactivated.`,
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
                title: "Archive product?",
                description: `"${name}" will be hidden from the store. Past orders keep their details. You can restore it later.`,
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
