import "server-only";
import { z } from "zod";

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(16),
  BETTER_AUTH_URL: z.string().url(),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  FACEBOOK_CLIENT_ID: z.string().min(1),
  FACEBOOK_CLIENT_SECRET: z.string().min(1),
  SHIPPING_FLAT_FEE: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, "must be a decimal amount")
    .default("0"),
  // Maya Checkout (D4). Online payment is enabled iff both keys are set.
  MAYA_PUBLIC_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  MAYA_SECRET_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  MAYA_API_BASE_URL: z.preprocess(
    emptyToUndefined,
    z.url().default("https://pg-sandbox.paymaya.com"),
  ),
  /** Comma-separated IPs allowed to call the Maya webhook. Empty = allow all (state is re-fetched from Maya). */
  MAYA_WEBHOOK_ALLOWED_IPS: z.preprocess(emptyToUndefined, z.string().optional()),
  /** Bearer secret for scheduled jobs (/api/cron/*). Unset = cron endpoints return 503. */
  CRON_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  /** Transactional email via Gmail SMTP. Enabled iff GMAIL_USER and GMAIL_APP_PASSWORD are both set. */
  GMAIL_USER: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  /** Google app password (not the account password). Whitespace is stripped: Google shows it in groups. */
  GMAIL_APP_PASSWORD: z.preprocess(
    (v) => (typeof v === "string" ? v.replace(/\s+/g, "") || undefined : v),
    z.string().optional(),
  ),
  EMAIL_REPLY_TO: z.preprocess(emptyToUndefined, z.string().optional()),
  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-flash-latest")),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/**
 * Validated server env. Lazy: parsed on first call, never at import time, so
 * `next build` does not fail when optional values are missing.
 */
export function getEnv(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse({
    ...process.env,
    NEXT_PUBLIC_APP_URL: emptyToUndefined(process.env.NEXT_PUBLIC_APP_URL),
  });
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  cached = parsed.data;
  return cached;
}
