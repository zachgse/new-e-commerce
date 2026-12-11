import "server-only";
import nodemailer from "nodemailer";
import type { EmailMessage, EmailSender } from "./types";

const PHASE_TIMEOUT_MS = 5_000;
/** Hard cap on the whole send; callers (checkout, webhook, admin actions) await it. */
const TOTAL_TIMEOUT_MS = 8_000;

/**
 * Gmail SMTP through nodemailer. Gmail rewrites any From other than the
 * authenticated account, so the sender is always "Pasabuy" + the Gmail address.
 * Errors are reduced to the nodemailer code and SMTP response code: the original
 * can contain recipient addresses or server responses, so it is never forwarded.
 */
export function createGmailSender(config: {
  user: string;
  appPassword: string;
  replyTo?: string;
}): EmailSender {
  const transport = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: config.user, pass: config.appPassword },
    connectionTimeout: PHASE_TIMEOUT_MS,
    greetingTimeout: PHASE_TIMEOUT_MS,
    socketTimeout: PHASE_TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  return {
    async send({ to, subject, html, text }: EmailMessage): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const send = transport.sendMail({
        from: { name: "Pasabuy", address: config.user },
        to,
        subject,
        html,
        text,
        ...(config.replyTo ? { replyTo: config.replyTo } : {}),
      });
      // A send that loses the race is not cancelled and may still be delivered.
      // Swallow its late rejection so it cannot become an unhandled rejection.
      send.catch(() => {});
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error("deadline"), { code: "ETIMEDOUT" })),
          TOTAL_TIMEOUT_MS,
        );
      });
      try {
        await Promise.race([send, deadline]);
      } catch (err) {
        throw new Error(describeSmtpError(err));
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function describeSmtpError(err: unknown): string {
  const e = (err ?? {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof e.code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(e.code) ? e.code : "UNKNOWN";
  const responseCode = typeof e.responseCode === "number" ? e.responseCode : undefined;
  let msg = `Gmail SMTP send failed (code ${code}`;
  if (responseCode !== undefined) msg += `, response ${responseCode}`;
  msg += ")";
  if (code === "EAUTH") msg += ": check GMAIL_USER and GMAIL_APP_PASSWORD";
  return msg;
}
