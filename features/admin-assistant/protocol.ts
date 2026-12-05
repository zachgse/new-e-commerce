import { z } from "zod";
import {
  MAX_MESSAGES,
  assistantMessageSchema,
} from "@/features/assistant/schemas";

// Client-safe (no server-only imports): shared by the admin assistant panel,
// the route handler and the tools.

export const MAX_ADMIN_PATH_LENGTH = 300;
export const MAX_ADMIN_TOOL_ROUNDS = 6;
export const ADMIN_MAX_OUTPUT_TOKENS = 2000;

/** Pathname + search of the current admin page. Must live under /admin. */
export const adminPathSchema = z
  .string()
  .max(MAX_ADMIN_PATH_LENGTH)
  .regex(/^\/admin(?:[/?#]\S*)?$/, "Must be an admin path");

/** Messages follow the storefront assistant's caps; `path` is the current admin page. */
export const adminAssistantRequestSchema = z
  .object({
    messages: z
      .array(assistantMessageSchema)
      .min(1)
      .transform((m) => m.slice(-MAX_MESSAGES)),
    path: adminPathSchema,
  })
  .refine((v) => v.messages[v.messages.length - 1]?.role === "user", {
    message: "Last message must be from the user",
    path: ["messages"],
  });
export type AdminAssistantRequest = z.infer<typeof adminAssistantRequestSchema>;

// ---- Response stream: newline-delimited JSON, one AssistantEvent per line.

/**
 * text   a chunk of the model's plain-text reply (append to the message)
 * table  a table built from a tool result (AI-05); the model never sees `rows`
 */
export type TableColumn = {
  key: string;
  label: string;
  /** money cells are integer cents; the UI formats them and the CSV writes decimals. */
  type: "text" | "number" | "money";
};
export type TableCell = string | number | null;
export type AssistantTable = {
  id: string;
  title: string;
  columns: TableColumn[];
  rows: Record<string, TableCell>[];
};

export type AssistantEvent =
  | { type: "text"; text: string }
  | ({ type: "table" } & AssistantTable);

const cellSchema = z.union([z.string(), z.number(), z.null()]);
/** Validates a table received from the stream or restored from sessionStorage. */
export const assistantTableSchema = z.object({
  id: z.string().max(40),
  title: z.string().max(300),
  columns: z.array(
    z.object({
      key: z.string().max(60),
      label: z.string().max(100),
      type: z.enum(["text", "number", "money"]),
    }),
  ).max(20),
  rows: z.array(z.record(z.string(), cellSchema)).max(500),
});
export const assistantEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  assistantTableSchema.extend({ type: z.literal("table") }),
]);
