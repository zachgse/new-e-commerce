import { ForbiddenError, UnauthorizedError } from "@/lib/errors";

/** Minimal actor shape; AppUser and the order viewer/actor types satisfy it. */
type Actor = { id: string | null; role: string; status?: string; isAnonymous?: boolean };

/**
 * Service-level guard (AUTH-05). Actions resolve the actor with
 * `requireAdmin()` (fresh DB read) and pass it down; every admin service entry
 * point re-asserts it so a service can never run for a non-admin caller.
 * Rejects missing, anonymous, inactive, and non-admin actors. A `system` actor
 * is not an admin and is rejected here; system paths must not call this.
 */
export function assertAdminActor<T extends Actor>(
  actor: T | null | undefined,
): asserts actor is T & { id: string; role: "admin" } {
  if (!actor) throw new UnauthorizedError();
  if (
    actor.id === null ||
    actor.isAnonymous === true ||
    (actor.status !== undefined && actor.status !== "active") ||
    actor.role !== "admin"
  ) {
    throw new ForbiddenError();
  }
}
