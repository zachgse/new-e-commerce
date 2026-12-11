import "server-only";
import { getEnv } from "@/lib/env";
import { createGmailSender } from "./gmail";
import type { EmailSender } from "./types";

export type { EmailMessage, EmailSender } from "./types";

let warnedDisabled = false;

/** The email sender, or null when GMAIL_USER and GMAIL_APP_PASSWORD are not both set. */
export function getEmailSender(): EmailSender | null {
  const env = getEnv();
  if (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) {
    if (!warnedDisabled) {
      warnedDisabled = true;
      console.warn(
        "[email] Order emails are disabled: set both GMAIL_USER and GMAIL_APP_PASSWORD to enable them.",
      );
    }
    return null;
  }
  return createGmailSender({
    user: env.GMAIL_USER,
    appPassword: env.GMAIL_APP_PASSWORD,
    replyTo: env.EMAIL_REPLY_TO,
  });
}
