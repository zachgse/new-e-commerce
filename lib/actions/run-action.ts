import "server-only";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { z } from "zod";
import { AppError, ValidationError, type FieldErrors } from "@/lib/errors";
import type { ActionResult } from "./result";

const GENERIC = "Something went wrong. Please try again.";

/** Flatten a zod error into { "path.to.field": "first message" }. */
export function zodFieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    out[key] ??= issue.message;
  }
  return out;
}

/** Parse with a zod schema or throw ValidationError. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(undefined, zodFieldErrors(r.error));
  return r.data;
}

/**
 * Wrap a server action body. AppErrors become safe structured errors;
 * unexpected errors are logged server-side only (NFR-09). Next control-flow
 * errors (redirect/notFound) are re-thrown.
 */
export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (isRedirectError(err) || isNextControlFlow(err)) throw err;
    if (err instanceof ValidationError) {
      return { ok: false, error: err.message, fieldErrors: err.fieldErrors, code: err.code };
    }
    if (err instanceof AppError) {
      return { ok: false, error: err.message, code: err.code };
    }
    if (err instanceof z.ZodError) {
      return { ok: false, error: "Please check the highlighted fields.", fieldErrors: zodFieldErrors(err), code: "VALIDATION" };
    }
    console.error("[action] unexpected error", err);
    return { ok: false, error: GENERIC, code: "INTERNAL" };
  }
}

function isNextControlFlow(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && (digest.startsWith("NEXT_") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"));
}
