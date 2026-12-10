export type EmailMessage = { to: string; subject: string; html: string; text: string };

export interface EmailSender {
  /** Throws on a transport or non-2xx error; callers decide how to handle it. */
  send(message: EmailMessage): Promise<void>;
}
