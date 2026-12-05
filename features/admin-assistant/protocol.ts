import { z } from "zod";
import { ADMIN_ASSISTANT_ACTION_KINDS, type AdminAssistantActionKind } from "@/lib/domain/constants";
import type { ProposalRow, RowResult } from "@/lib/db/types";
import {
  MAX_MESSAGES,
  assistantMessageSchema,
} from "@/features/assistant/schemas";

// Client-safe (no server-only imports): shared by the admin assistant panel,
// the route handler and the tools.

export const MAX_ADMIN_PATH_LENGTH = 300;
export const MAX_ADMIN_TOOL_ROUNDS = 6;
export const ADMIN_MAX_OUTPUT_TOKENS = 2000;
/** AI-13: rows per proposal (the DB enforces it too). */
export const MAX_PROPOSAL_ROWS = 50;
export const PROPOSAL_TTL_MINUTES = 10;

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
 * proposal  a server-stored change proposal awaiting the admin's confirmation (AI-08)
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

/** A proposal row as the client needs it (the server-only `expected` values stay on the server). */
export type ProposalCardRow = Omit<ProposalRow, "expected"> & { meta?: RowMeta };
/** Extra display data kept inside the row's jsonb (no schema change): shown in its own elements. */
export type RowMeta = { customerName?: string; refundWarning?: boolean };

export type ProposalPayload = {
  id: string;
  kind: AdminAssistantActionKind;
  summary: string;
  rows: ProposalCardRow[];
  /** ISO timestamp */
  expiresAt: string;
};

export type AssistantEvent =
  | { type: "text"; text: string }
  | ({ type: "table" } & AssistantTable)
  | ({ type: "proposal" } & ProposalPayload);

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
export const proposalRowSchema = z.object({
  rowId: z.string().max(40),
  entity: z.enum(["category", "product", "order"]),
  entityId: z.string().max(60).nullable(),
  label: z.string().max(400),
  changes: z.record(z.string().max(40), z.object({ from: z.unknown(), to: z.unknown() })),
  meta: z.object({ customerName: z.string().max(200).optional(), refundWarning: z.boolean().optional() }).optional(),
});
export const proposalPayloadSchema = z.object({
  id: z.string().max(60),
  kind: z.enum(ADMIN_ASSISTANT_ACTION_KINDS),
  summary: z.string().max(600),
  rows: z.array(proposalRowSchema).min(1).max(MAX_PROPOSAL_ROWS),
  expiresAt: z.string().max(40),
});
export const assistantEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  assistantTableSchema.extend({ type: z.literal("table") }),
  proposalPayloadSchema.extend({ type: z.literal("proposal") }),
]);

// ---- Confirm / cancel actions (shared by the card and the server action)

/** Per-row outcome returned to the card. `entityId` is set for created records (not persisted). */
export type ConfirmRowResult = RowResult & { entityId?: string };
export type ConfirmProposalResult = { id: string; status: "completed"; results: ConfirmRowResult[] };
export type CancelProposalResult = { id: string; status: "cancelled" };

export const confirmProposalSchema = z.object({
  id: z.string().max(60),
  excludedRowIds: z.array(z.string().max(40)).max(MAX_PROPOSAL_ROWS).optional(),
});
export type ConfirmProposalInput = z.infer<typeof confirmProposalSchema>;
export const cancelProposalSchema = z.object({ id: z.string().max(60) });
