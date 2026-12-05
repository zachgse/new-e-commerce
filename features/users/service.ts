import "server-only";
import { UUID_RE } from "@/lib/utils/uuid";
import { z } from "zod";
import type { AppUser } from "@/lib/auth/session";
import { db as defaultDb, type Database } from "@/lib/db/client";
import { parseInput } from "@/lib/actions/run-action";
import {
  USER_ROLES,
  USER_STATUSES,
  type OrderStatus,
  type PaymentStatus,
  type UserRole,
  type UserStatus,
} from "@/lib/domain/constants";
import { toCents } from "@/lib/domain/money";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { assertAdminActor } from "@/lib/auth/assert-admin";
import { diffChanges } from "@/features/audit-log/diff";
import { recordAdminAudit } from "@/features/audit-log/service";
import type { AuditContext } from "@/features/audit-log/types";
import type { AdminUserQuery } from "./query";
import * as repo from "./repository";
import type { AdminUserDetail, AdminUserPage, AdminUserSummary } from "./types";

// User administration (USER-01..07). Every entry point takes the acting user
// (from requireAdmin()) and re-asserts it. Sensitive auth data is never read.

export type UserDeps = { db?: Database; audit?: AuditContext };

export const roleSchema = z.object({ role: z.enum(USER_ROLES, { error: "Choose a valid role." }) });
export const statusSchema = z.object({
  status: z.enum(USER_STATUSES, { error: "Choose a valid status." }),
});

const RECENT_ORDERS_LIMIT = 10;

function toSummary(row: repo.UserRow): AdminUserSummary {
  return {
    id: row.id,
    name: row.name || `${row.firstName} ${row.lastName}`.trim() || row.email,
    email: row.email,
    phone: row.phone,
    role: row.role as UserRole,
    status: row.status as UserStatus,
    isAnonymous: row.isAnonymous,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listAdminUsers(
  actor: AppUser,
  query: AdminUserQuery,
  deps: UserDeps = {},
): Promise<AdminUserPage> {
  assertAdminActor(actor);
  const { items, total } = await repo.listUsers(query, deps.db ?? defaultDb);
  return {
    items: items.map(toSummary),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export async function getAdminUserDetail(
  actor: AppUser,
  id: string,
  deps: UserDeps = {},
): Promise<AdminUserDetail | null> {
  assertAdminActor(actor);
  if (!UUID_RE.test(id)) return null;
  const db = deps.db ?? defaultDb;
  const row = await repo.findUserById(id, db);
  if (!row) return null;
  const [orderCount, recent] = await Promise.all([
    repo.countOrdersForUser(id, db),
    repo.recentOrdersForUser(id, RECENT_ORDERS_LIMIT, db),
  ]);
  return {
    ...toSummary(row),
    firstName: row.firstName,
    lastName: row.lastName,
    updatedAt: row.updatedAt.toISOString(),
    orderCount,
    recentOrders: recent.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status as OrderStatus,
      paymentStatus: o.paymentStatus as PaymentStatus,
      totalCents: toCents(o.totalAmount),
      createdAt: o.createdAt.toISOString(),
    })),
  };
}

type Change = { role?: UserRole; status?: UserStatus };

/**
 * Shared transactional core for role/status changes. Rules:
 *  - actor must still be an active admin (re-verified under lock);
 *  - an admin cannot change their OWN role or status (no self-lockout);
 *  - the last active admin cannot be demoted or deactivated;
 *  - anonymous guests cannot become admins;
 *  - deactivating a user deletes their sessions (immediate logout).
 */
async function applyChange(
  actor: AppUser,
  userId: string,
  change: Change,
  db: Database,
  audit?: AuditContext,
): Promise<{ changed: boolean }> {
  if (!UUID_RE.test(userId)) throw new NotFoundError("That user no longer exists.");
  if (actor.id === userId) {
    throw new ForbiddenError("You cannot change your own role or status.");
  }

  return db.transaction(async (tx) => {
    const locked = await repo.lockAdminsAndTarget(tx, userId);
    const activeAdmins = locked.filter((u) => u.role === "admin" && u.status === "active");
    if (!activeAdmins.some((u) => u.id === actor.id)) throw new ForbiddenError();

    const target = locked.find((u) => u.id === userId);
    if (!target) throw new NotFoundError("That user no longer exists.");

    const newRole = change.role ?? (target.role as UserRole);
    const newStatus = change.status ?? (target.status as UserStatus);
    if (newRole === target.role && newStatus === target.status) return { changed: false };

    if (newRole === "admin" && target.isAnonymous) {
      throw new ValidationError("Guest accounts cannot be made administrators.", {
        role: "Guest accounts cannot be made administrators.",
      });
    }

    const wasActiveAdmin = target.role === "admin" && target.status === "active";
    const willBeActiveAdmin = newRole === "admin" && newStatus === "active";
    if (wasActiveAdmin && !willBeActiveAdmin) {
      const remaining = activeAdmins.filter((u) => u.id !== userId);
      if (remaining.length === 0) {
        throw new ConflictError("You cannot demote or deactivate the last active administrator.");
      }
    }

    await repo.updateUserRoleStatus(tx, userId, {
      ...(change.role ? { role: change.role } : {}),
      ...(change.status ? { status: change.status } : {}),
    });
    if (newStatus === "inactive") await repo.deleteSessionsForUser(tx, userId);
    // Same transaction as the change (AUDIT-02). The label is the target's email,
    // which admins already see on the users pages.
    await recordAdminAudit(tx, {
      actor: { id: actor.id, email: actor.email },
      action: change.role ? "user.role_change" : "user.status_change",
      entityType: "user",
      entityId: userId,
      entityLabel: target.email,
      changes: change.role
        ? diffChanges({ role: [target.role, newRole] })
        : diffChanges({ status: [target.status, newStatus] }),
      metadata: change.status && newStatus === "inactive" ? { sessionsRevoked: true } : null,
      audit,
    });
    return { changed: true };
  });
}

export async function changeUserRole(
  admin: AppUser,
  userId: string,
  role: unknown,
  deps: UserDeps = {},
): Promise<{ changed: boolean }> {
  assertAdminActor(admin);
  const { role: parsed } = parseInput(roleSchema, { role });
  return applyChange(admin, userId, { role: parsed }, deps.db ?? defaultDb, deps.audit);
}

export async function changeUserStatus(
  admin: AppUser,
  userId: string,
  status: unknown,
  deps: UserDeps = {},
): Promise<{ changed: boolean }> {
  assertAdminActor(admin);
  const { status: parsed } = parseInput(statusSchema, { status });
  return applyChange(admin, userId, { status: parsed }, deps.db ?? defaultDb, deps.audit);
}
