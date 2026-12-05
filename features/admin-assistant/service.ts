import "server-only";
import { GoogleGenAI, type Content, type FunctionCall, type Part } from "@google/genai";
import type { AppUser } from "@/lib/auth/session";
import type { Database } from "@/lib/db/client";
import type { AssistantMessage } from "@/features/assistant/schemas";
import { manilaDay, manilaWeekday } from "./dates";
import { buildSystemInstruction, sanitizeAdminPath } from "./prompt";
import { ADMIN_MAX_OUTPUT_TOKENS, MAX_ADMIN_TOOL_ROUNDS, type AssistantEvent } from "./protocol";
import { ALL_FUNCTION_DECLARATIONS, executeTool } from "./tools";

const FRIENDLY_ERROR = "Sorry, I couldn't respond right now. Please try again in a moment.";
const NO_ANSWER = "I couldn't finish that in one go. Please narrow the request.";
const FRIENDLY_BUSY = "The assistant is busy at the moment. Please try again in a minute.";

/** The admin's latest message, kept with a proposal as its audit context (max 1000 chars). */
function latestUserText(messages: AssistantMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i].text.slice(0, 1000);
  }
  return "";
}

function isQuotaError(err: unknown): boolean {
  const e = err as { status?: number; code?: number } | null;
  return e?.status === 429 || e?.code === 429;
}

/**
 * Streams the admin assistant reply as events. Text comes from the model;
 * tables come from tool results (AI-05). The model only ever receives each
 * tool's `toModel` projection (AI-06). Never throws: failures are logged and
 * surfaced as a short text event.
 */
export async function* streamAdminAssistantReply(
  messages: AssistantMessage[],
  config: { apiKey: string; model: string; admin: AppUser; path: string; signal?: AbortSignal },
  deps: { db?: Database } = {},
): AsyncGenerator<AssistantEvent> {
  const signal = config.signal;
  const ai = new GoogleGenAI({ apiKey: config.apiKey });
  const systemInstruction = buildSystemInstruction({
    today: manilaDay(),
    weekday: manilaWeekday(),
    path: sanitizeAdminPath(config.path),
  });
  const contents: Content[] = messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
  const tools = [{ functionDeclarations: ALL_FUNCTION_DECLARATIONS }];
  const requestText = latestUserText(messages);
  let tableCount = 0;
  let emittedText = false;

  try {
    for (let round = 0; round <= MAX_ADMIN_TOOL_ROUNDS; round++) {
      if (signal?.aborted) return;
      const stream = await ai.models.generateContentStream({
        model: config.model,
        contents,
        config: {
          systemInstruction,
          // After the round cap, withhold tools so the model must answer in text.
          tools: round < MAX_ADMIN_TOOL_ROUNDS ? tools : undefined,
          maxOutputTokens: ADMIN_MAX_OUTPUT_TOKENS,
          abortSignal: signal,
        },
      });

      const modelParts: Part[] = [];
      const calls: FunctionCall[] = [];
      let separate = emittedText && round > 0;
      let roundHadText = false;
      const toolsOffered = round < MAX_ADMIN_TOOL_ROUNDS;
      for await (const chunk of stream) {
        if (signal?.aborted) return;
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (part.functionCall) {
            // Tools are withheld in the final round: never run a call made anyway.
            if (toolsOffered) {
              modelParts.push(part);
              calls.push(part.functionCall);
            }
            continue;
          }
          modelParts.push(part);
          if (part.text && !part.thought) {
            roundHadText = true;
            // Keep text from different rounds apart.
            yield { type: "text", text: separate ? `\n\n${part.text}` : part.text };
            separate = false;
            emittedText = true;
          }
        }
      }

      if (!toolsOffered && !roundHadText && !signal?.aborted) {
        yield { type: "text", text: (emittedText ? "\n\n" : "") + NO_ANSWER };
        return;
      }
      if (calls.length === 0 || signal?.aborted) return;

      contents.push({ role: "model", parts: modelParts });
      const responses: Part[] = [];
      for (const call of calls) {
        if (signal?.aborted) return;
        const out = await executeTool(call.name ?? "", call.args, {
          admin: config.admin,
          db: deps.db,
          requestText,
        });
        if (out.table) {
          tableCount += 1;
          yield { type: "table", id: `t${tableCount}`, ...out.table };
        }
        if (out.proposal) yield { type: "proposal", ...out.proposal };
        responses.push({ functionResponse: { id: call.id, name: call.name, response: out.model } });
      }
      contents.push({ role: "user", parts: responses });
    }
  } catch (err) {
    // A client disconnect is not an error and needs no reply.
    if (signal?.aborted) return;
    console.error("[admin-assistant] Gemini request failed", err);
    yield { type: "text", text: `${emittedText ? "\n\n" : ""}${isQuotaError(err) ? FRIENDLY_BUSY : FRIENDLY_ERROR}` };
  }
}
