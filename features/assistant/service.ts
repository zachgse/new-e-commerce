import "server-only";
import { GoogleGenAI, Type, type Content, type FunctionCall, type Part } from "@google/genai";
import { searchProducts } from "@/features/products/services/catalog-service";
import { formatPHP } from "@/lib/utils/format";
import { SYSTEM_INSTRUCTION } from "./prompt";
import type { AssistantMessage } from "./schemas";

const MAX_TOOL_ROUNDS = 3;
const SEARCH_LIMIT = 6;
const FRIENDLY_ERROR = "Sorry, I couldn't respond right now. Please try again in a moment.";
const FRIENDLY_BUSY = "The assistant is busy at the moment. Please try again in a minute.";

const tools = [
  {
    functionDeclarations: [
      {
        name: "search_products",
        description:
          "Search the Pasabuy catalog of active products by keyword. Returns name, price in PHP, and product link.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: "Search keywords, e.g. 'wireless earbuds'." },
          },
          required: ["query"],
        },
      },
    ],
  },
];

async function runTool(call: FunctionCall): Promise<Record<string, unknown>> {
  if (call.name !== "search_products") return { error: "Unknown tool" };
  const query = typeof call.args?.query === "string" ? call.args.query.trim().slice(0, 100) : "";
  if (query.length < 2) return { products: [], note: "Query too short" };
  const products = await searchProducts(query, SEARCH_LIMIT);
  return {
    products: products.map((p) => ({
      name: p.name,
      slug: p.slug,
      price: formatPHP(p.priceCents),
      url: `/products/${p.slug}`,
    })),
  };
}

function isQuotaError(err: unknown): boolean {
  const e = err as { status?: number; code?: number } | null;
  return e?.status === 429 || e?.code === 429;
}

/**
 * Streams the assistant reply as text chunks. Never throws: failures are
 * logged server-side and surfaced as a short friendly message.
 */
export async function* streamAssistantReply(
  messages: AssistantMessage[],
  config: { apiKey: string; model: string; signal?: AbortSignal },
): AsyncGenerator<string> {
  const signal = config.signal;
  const ai = new GoogleGenAI({ apiKey: config.apiKey });
  const contents: Content[] = messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      if (signal?.aborted) return;
      const stream = await ai.models.generateContentStream({
        model: config.model,
        contents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          // After the tool-round cap, withhold tools so the model must answer in text.
          tools: round < MAX_TOOL_ROUNDS ? tools : undefined,
          maxOutputTokens: 800,
          abortSignal: signal,
        },
      });

      const modelParts: Part[] = [];
      const calls: FunctionCall[] = [];
      for await (const chunk of stream) {
        if (signal?.aborted) return;
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          modelParts.push(part);
          if (part.functionCall) calls.push(part.functionCall);
          else if (part.text && !part.thought) yield part.text;
        }
      }

      if (calls.length === 0 || signal?.aborted) return;

      contents.push({ role: "model", parts: modelParts });
      const responses: Part[] = [];
      for (const call of calls) {
        if (signal?.aborted) return;
        let response: Record<string, unknown>;
        try {
          response = await runTool(call);
        } catch (err) {
          console.error("[assistant] tool failed", err);
          response = { error: "Tool failed" };
        }
        responses.push({
          functionResponse: { id: call.id, name: call.name, response },
        });
      }
      contents.push({ role: "user", parts: responses });
    }
  } catch (err) {
    // A client disconnect is not an error and needs no reply.
    if (signal?.aborted) return;
    console.error("[assistant] Gemini request failed", err);
    yield isQuotaError(err) ? FRIENDLY_BUSY : FRIENDLY_ERROR;
  }
}
