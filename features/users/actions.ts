"use server";

import type { ActionResult } from "@/lib/actions";
import { runAction } from "@/lib/actions/run-action";
import { requireAdmin } from "@/lib/auth/session";
import { changeUserRole, changeUserStatus } from "./service";

// requireAdmin() re-reads the actor from the database on every call, so a
// demoted or deactivated admin loses write access immediately (AUTH-05).

export async function changeUserRoleAction(
  userId: string,
  role: string,
): Promise<ActionResult<{ changed: boolean }>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    return changeUserRole(admin, userId, role);
  });
}

export async function changeUserStatusAction(
  userId: string,
  status: string,
): Promise<ActionResult<{ changed: boolean }>> {
  return runAction(async () => {
    const admin = await requireAdmin();
    return changeUserStatus(admin, userId, status);
  });
}
