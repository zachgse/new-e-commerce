"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, UserCheck, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { USER_ROLES, USER_STATUSES, type UserRole, type UserStatus } from "@/lib/domain/constants";
import { changeUserRoleAction, changeUserStatusAction } from "@/features/users/actions";

type Pending =
  | { kind: "role"; value: UserRole }
  | { kind: "status"; value: UserStatus }
  | null;

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * Role & status controls. Server rules (own account, last admin, guests) are
 * authoritative; `isSelf`/`isGuest` here only disable controls for clarity.
 */
export function UserControls({
  userId,
  name,
  role,
  status,
  isSelf,
  isGuest,
}: {
  userId: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  isSelf: boolean;
  isGuest: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [roleChoice, setRoleChoice] = useState<UserRole>(role);
  const [statusChoice, setStatusChoice] = useState<UserStatus>(status);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const roleId = useId();
  const statusId = useId();

  function confirm() {
    if (!pending) return;
    startTransition(async () => {
      const result =
        pending.kind === "role"
          ? await changeUserRoleAction(userId, pending.value)
          : await changeUserStatusAction(userId, pending.value);
      setPending(null);
      if (result.ok) {
        setError(null);
        toast.success(
          pending.kind === "role" ? `Role changed to ${pending.value}.` : `Account is now ${pending.value}.`,
        );
        router.refresh();
      } else {
        setError(result.fieldErrors?.role ?? result.fieldErrors?.status ?? result.error);
        if (pending.kind === "role") setRoleChoice(role);
        else setStatusChoice(status);
      }
    });
  }

  const lockedReason = isSelf
    ? "You cannot change your own role or status."
    : null;
  const roleDirty = roleChoice !== role;
  const statusDirty = statusChoice !== status;

  const dialog = (() => {
    if (!pending) return { title: "", description: "" };
    if (pending.kind === "role") {
      return pending.value === "admin"
        ? {
            title: "Grant administrator access?",
            description: `${name} will be able to manage products, orders and users.`,
          }
        : {
            title: "Remove administrator access?",
            description: `${name} will no longer be able to open the admin dashboard.`,
          };
    }
    return pending.value === "inactive"
      ? {
          title: "Deactivate this account?",
          description: `${name} will be logged out immediately and cannot sign in until reactivated.`,
        }
      : { title: "Reactivate this account?", description: `${name} will be able to sign in again.` };
  })();

  return (
    <section aria-labelledby={`${roleId}-h`} className="rounded-md border border-line p-4">
      <h2 id={`${roleId}-h`} className="text-lg font-semibold">
        Role and status
      </h2>
      {lockedReason ? <p className="mt-1 text-sm text-ink-muted">{lockedReason}</p> : null}
      {isGuest ? (
        <p className="mt-1 text-sm text-ink-muted">Guest accounts cannot be made administrators.</p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Select
              id={roleId}
              label="Role"
              value={roleChoice}
              disabled={isSelf || isPending}
              onChange={(e) => setRoleChoice(e.target.value as UserRole)}
            >
              {USER_ROLES.filter((r) => !(isGuest && r === "admin")).map((r) => (
                <option key={r} value={r}>
                  {cap(r)}
                </option>
              ))}
            </Select>
          </div>
          <Button
            icon={<ShieldCheck aria-hidden className="size-4" />}
            disabled={isSelf || !roleDirty || isPending}
            onClick={() => setPending({ kind: "role", value: roleChoice })}
          >
            Update role
          </Button>
        </div>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Select
              id={statusId}
              label="Status"
              value={statusChoice}
              disabled={isSelf || isPending}
              onChange={(e) => setStatusChoice(e.target.value as UserStatus)}
            >
              {USER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {cap(s)}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant={statusChoice === "inactive" ? "danger" : "primary"}
            icon={
              statusChoice === "inactive" ? (
                <UserX aria-hidden className="size-4" />
              ) : (
                <UserCheck aria-hidden className="size-4" />
              )
            }
            disabled={isSelf || !statusDirty || isPending}
            onClick={() => setPending({ kind: "status", value: statusChoice })}
          >
            Update status
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={pending !== null}
        title={dialog.title}
        description={dialog.description}
        confirmLabel="Confirm"
        tone={pending?.kind === "status" && pending.value === "inactive" ? "danger" : "primary"}
        loading={isPending}
        onConfirm={confirm}
        onCancel={() => {
          setPending(null);
          setRoleChoice(role);
          setStatusChoice(status);
        }}
      />
    </section>
  );
}
