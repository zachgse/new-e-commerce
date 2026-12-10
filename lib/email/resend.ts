import "server-only";
import type { EmailMessage, EmailSender } from "./types";

const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

/** Resend over plain fetch (no SDK). Never includes the body or address in errors. */
export function createResendSender(config: {
  apiKey: string;
  from: string;
  replyTo?: string;
}): EmailSender {
  return {
    async send({ to, subject, html, text }: EmailMessage): Promise<void> {
      const res = await fetch(RESEND_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: config.from,
          to: [to],
          subject,
          html,
          text,
          ...(config.replyTo ? { reply_to: config.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Resend responded with HTTP ${res.status}`);
    },
  };
}
