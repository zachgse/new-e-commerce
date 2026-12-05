import { z } from "zod";

export const MAX_MESSAGES = 20;
export const MAX_TEXT_LENGTH = 2000;

/** Model replies can be longer than user input; they are echoed back in the history. */
export const MAX_MODEL_TEXT_LENGTH = 8000;

// Client-safe: no server-only imports; used by the widget and the route handler.
export const assistantMessageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), text: z.string().trim().min(1).max(MAX_TEXT_LENGTH) }),
  z.object({
    role: z.literal("model"),
    text: z.string().trim().min(1).max(MAX_MODEL_TEXT_LENGTH),
  }),
]);

/** Shared by the chat client and the route handler. Keeps the most recent 20. */
export const assistantRequestSchema = z
  .object({
    messages: z
      .array(assistantMessageSchema)
      .min(1)
      .transform((m) => m.slice(-MAX_MESSAGES)),
  })
  .refine((v) => v.messages[v.messages.length - 1]?.role === "user", {
    message: "Last message must be from the user",
    path: ["messages"],
  });

export type AssistantMessage = z.infer<typeof assistantMessageSchema>;
export type AssistantRequest = z.infer<typeof assistantRequestSchema>;
