"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Eye, EyeOff, Pencil, RotateCcw } from "lucide-react";
import { buttonClasses, Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import type { ProductStatus } from "@/lib/domain/constants";
import { changeProductStatusAction } from "@/features/products/admin/actions";

type Pending = { status: ProductStatus; title: string; description: string; label: string } | null;

/** Edit link + activate/deactivate + archive (with confirmation). No hard delete. */
export function ProductRowActions({
  id,
  name,
  status,
}: {
  id: string;
  name: string;
  status: ProductStatus;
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
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <Link
        href={`/admin/products/${id}`}
        aria-label={`Edit ${name}`}
        className={buttonClasses({ variant: "outline", size: "sm" })}
      >
        <Pencil aria-hidden className="size-4" />
        Edit
      </Link>
      {status === "active" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={isPending}
          aria-label={`Deactivate ${name}`}
          icon={<EyeOff aria-hidden className="size-4" />}
          onClick={() =>
            setConfirm({
              status: "inactive",
              title: "Deactivate product?",
              description: `"${name}" will be hidden from the store and cannot be ordered until reactivated.`,
              label: "Deactivate",
            })
          }
        >
          Deactivate
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          loading={isPending && confirm === null}
          aria-label={`${status === "archived" ? "Restore" : "Activate"} ${name}`}
          icon={status === "archived" ? <RotateCcw aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
          onClick={() => run("active")}
        >
          {status === "archived" ? "Restore" : "Activate"}
        </Button>
      )}
      {status !== "archived" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={isPending}
          aria-label={`Archive ${name}`}
          icon={<Archive aria-hidden className="size-4" />}
          onClick={() =>
            setConfirm({
              status: "archived",
              title: "Archive product?",
              description: `"${name}" will be hidden from the store. Past orders keep their details. You can restore it later.`,
              label: "Archive",
            })
          }
        >
          Archive
        </Button>
      ) : null}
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
