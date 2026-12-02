// Product input validation (PROD-04/05/06, implementation.md §5). Pure module:
// the SAME schema is used by the client form (pre-validation) and the server
// action/service (authoritative).
import { z } from "zod";
import { PRODUCT_STATUSES } from "@/lib/domain/constants";
import { fromCents, toCents } from "@/lib/domain/money";
import { UUID_RE } from "@/lib/utils/uuid";

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_STOCK = 2_147_483_647; // Postgres integer

/** lowercase kebab-case; empty string when nothing usable remains. */
export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 200)
    .replace(/-+$/g, "");
}

/** null/undefined/blank -> undefined so optional fields behave. */
const blankToUndefined = (v: unknown) =>
  v == null || (typeof v === "string" && v.trim() === "") ? undefined : v;

export const productInputSchema = z.object({
  name: z
    .string({ error: "Name is required." })
    .trim()
    .min(1, "Name is required.")
    .max(255, "Name must be 255 characters or fewer."),
  slug: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .toLowerCase()
      .max(200, "Slug must be 200 characters or fewer.")
      .regex(SLUG_RE, "Use lowercase letters, numbers and single hyphens only.")
      .optional(),
  ),
  description: z.preprocess(
    blankToUndefined,
    z.string().trim().max(5000, "Description must be 5000 characters or fewer.").optional(),
  ),
  categoryId: z
    .string({ error: "Category is required." })
    .trim()
    .min(1, "Category is required.")
    .regex(UUID_RE, "Choose a valid category."),
  stock: z
    .string({ error: "Stock is required." })
    .trim()
    .regex(/^\d+$/, "Stock must be a whole number, 0 or more.")
    .transform(Number)
    .pipe(z.number().max(MAX_STOCK, "Stock is too large.")),
  amount: z
    .string({ error: "Price is required." })
    .trim()
    .regex(
      /^\d{1,10}(\.\d{1,2})?$/,
      "Enter a price of 0 or more with up to 2 decimals (max 9,999,999,999.99).",
    )
    // Normalize exactly via integer cents: "5" -> "5.00" (D7).
    .transform((v) => fromCents(toCents(v))),
  status: z.enum(PRODUCT_STATUSES, { error: "Choose a valid status." }),
});

/** Validated + normalized product input. */
export type ProductInput = z.output<typeof productInputSchema>;

/** Raw form field values (what the browser holds). */
export type ProductFormValues = {
  name: string;
  slug: string;
  description: string;
  categoryId: string;
  stock: string;
  amount: string;
  status: string;
  /**
   * Edit form only: the stock the admin loaded the form with. Used for
   * optimistic concurrency; omitted by create and by legacy callers.
   */
  expectedStock?: string;
};

/** Parse the optional expectedStock form value; undefined when absent/invalid. */
export function parseExpectedStock(raw: unknown): number | undefined {
  const v = (raw as { expectedStock?: unknown } | null | undefined)?.expectedStock;
  if (typeof v !== "string" || !/^\d{1,10}$/.test(v.trim())) return undefined;
  const n = Number(v.trim());
  return n <= MAX_STOCK ? n : undefined;
}

export const productStatusSchema = z.enum(PRODUCT_STATUSES, { error: "Choose a valid status." });

/** Read the text fields from FormData (missing -> ""). */
export function productValuesFromFormData(fd: FormData): ProductFormValues {
  const s = (k: string) => {
    const v = fd.get(k);
    return typeof v === "string" ? v : "";
  };
  const expectedStock = fd.get("expectedStock");
  return {
    ...(typeof expectedStock === "string" ? { expectedStock } : {}),
    name: s("name"),
    slug: s("slug"),
    description: s("description"),
    categoryId: s("categoryId"),
    stock: s("stock"),
    amount: s("amount"),
    status: s("status"),
  };
}

/** The uploaded file field, or null when none was chosen. */
export function productImageFromFormData(fd: FormData): File | null {
  const f = fd.get("image");
  return f instanceof File && f.size > 0 ? f : null;
}
