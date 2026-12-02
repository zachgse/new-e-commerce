// Category input validation (CAT-01..05). Pure module: the SAME schema is used
// by the client form (pre-validation) and the server action/service (authoritative).
import { z } from "zod";
import { CATEGORY_STATUSES } from "@/lib/domain/constants";
import { SLUG_RE, slugify } from "@/features/products/admin/schemas";

export { SLUG_RE, slugify };

/** categories.slug is varchar(120). */
export const MAX_CATEGORY_SLUG = 120;

/** null/undefined/blank -> undefined so optional fields behave. */
const blankToUndefined = (v: unknown) =>
  v == null || (typeof v === "string" && v.trim() === "") ? undefined : v;

export const categoryInputSchema = z.object({
  name: z
    .string({ error: "Name is required." })
    .trim()
    .min(1, "Name is required.")
    .max(100, "Name must be 100 characters or fewer."),
  slug: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .toLowerCase()
      .max(MAX_CATEGORY_SLUG, `Slug must be ${MAX_CATEGORY_SLUG} characters or fewer.`)
      .regex(SLUG_RE, "Use lowercase letters, numbers and single hyphens only.")
      .optional(),
  ),
  description: z.preprocess(
    blankToUndefined,
    z.string().trim().max(2000, "Description must be 2000 characters or fewer.").optional(),
  ),
  status: z.enum(CATEGORY_STATUSES, { error: "Choose a valid status." }),
});

/** Validated + normalized category input. */
export type CategoryInput = z.output<typeof categoryInputSchema>;

/** Raw form field values (what the browser holds). */
export type CategoryFormValues = {
  name: string;
  slug: string;
  description: string;
  status: string;
};

export const categoryStatusSchema = z.enum(CATEGORY_STATUSES, { error: "Choose a valid status." });
