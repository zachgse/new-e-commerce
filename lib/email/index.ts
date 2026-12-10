import "server-only";
import { getEnv } from "@/lib/env";
import { createResendSender } from "./resend";
import type { EmailSender } from "./types";

export type { EmailMessage, EmailSender } from "./types";

/** The email sender, or null when RESEND_API_KEY and EMAIL_FROM are not both set. */
export function getEmailSender(): EmailSender | null {
  const env = getEnv();
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return null;
  return createResendSender({
    apiKey: env.RESEND_API_KEY,
    from: env.EMAIL_FROM,
    replyTo: env.EMAIL_REPLY_TO,
  });
}
