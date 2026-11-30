import type { FieldErrors } from "@/lib/errors";

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: FieldErrors; code?: string };

export const ok = <T>(data: T): ActionResult<T> => ({ ok: true, data });
