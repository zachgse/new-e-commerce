// streamAdminAssistantReply with @google/genai and the tool executor mocked (AI-03..AI-06).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ generate: vi.fn(), execute: vi.fn() }));

vi.mock("@google/genai", async (orig) => ({
  ...(await orig<typeof import("@google/genai")>()),
  GoogleGenAI: class {
    models = { generateContentStream: h.generate };
  },
}));
vi.mock("@/features/admin-assistant/tools", async (orig) => ({
  ...(await orig<typeof import("@/features/admin-assistant/tools")>()),
  executeTool: h.execute,
}));

import { streamAdminAssistantReply } from "@/features/admin-assistant/service";
import { ADMIN_MAX_OUTPUT_TOKENS, MAX_ADMIN_TOOL_ROUNDS, type AssistantEvent } from "@/features/admin-assistant/protocol";

type P = Record<string, unknown>;
async function* chunks(...parts: P[][]) {
  for (const p of parts) yield { candidates: [{ content: { parts: p } }] };
}
const callStream = (name = "list_categories", id = "c1", args: unknown = {}) =>
  chunks([{ functionCall: { id, name, args } }]);
const textStream = (...t: string[]) => chunks(...t.map((x) => [{ text: x }]));

const admin = { id: "a", role: "admin", status: "active" } as never;
const msgs = [{ role: "user" as const, text: "hi" }];
async function collect(over: { signal?: AbortSignal; path?: string } = {}): Promise<AssistantEvent[]> {
  const out: AssistantEvent[] = [];
  for await (const e of streamAdminAssistantReply(msgs, { apiKey: "k", model: "m", admin, path: over.path ?? "/admin", signal: over.signal })) out.push(e);
  return out;
}
const tbl = { title: "T", columns: [{ key: "a", label: "A", type: "text" as const }], rows: [{ a: "x" }] };

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.generate.mockReset();
  h.execute.mockReset();
  h.execute.mockResolvedValue({ table: tbl, model: { ok: true } });
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

describe("streamAdminAssistantReply", () => {
  it("streams text events and skips thought parts; passes model, system prompt, tools, token cap", async () => {
    h.generate.mockResolvedValueOnce(chunks([{ text: "reasoning", thought: true }, { text: "Hello" }]));
    expect(await collect()).toEqual([{ type: "text", text: "Hello" }]);
    const arg = h.generate.mock.calls[0][0];
    expect(arg.model).toBe("m");
    expect(arg.config.maxOutputTokens).toBe(ADMIN_MAX_OUTPUT_TOKENS);
    expect(arg.config.tools[0].functionDeclarations).toHaveLength(16);
    expect(arg.config.systemInstruction).toContain("Asia/Manila");
    expect(arg.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
  });

  it("runs a tool as the admin, emits a table event with an incrementing id, feeds only `model` back", async () => {
    h.execute.mockResolvedValue({ table: tbl, model: { shown: 1 } });
    h.generate
      .mockResolvedValueOnce(callStream("find_orders", "c1", { limit: 5 }))
      .mockResolvedValueOnce(callStream("list_categories", "c2"))
      .mockResolvedValueOnce(textStream("Done"));
    const events = await collect();
    expect(events.map((e) => e.type)).toEqual(["table", "table", "text"]);
    expect(events.filter((e) => e.type === "table").map((e) => (e as { id: string }).id)).toEqual(["t1", "t2"]);
    expect(h.execute).toHaveBeenNthCalledWith(1, "find_orders", { limit: 5 }, { admin, db: undefined, requestText: "hi" });
    // The contents array is shared and grows, so look for the entries by shape.
    const contents = h.generate.mock.calls[1][0].contents as { role: string; parts: P[] }[];
    const i = contents.findIndex((c) => c.parts.some((x) => (x.functionResponse as P | undefined)?.id === "c1"));
    expect(contents[i - 1].role).toBe("model");
    expect(contents[i]).toEqual({
      role: "user",
      parts: [{ functionResponse: { id: "c1", name: "find_orders", response: { shown: 1 } } }],
    });
    expect(JSON.stringify(contents)).not.toContain('"rows"');
  });

  it("a tool error result yields no table event but is still returned to the model", async () => {
    h.execute.mockResolvedValue({ table: null, model: { error: "Invalid arguments." } });
    h.generate.mockResolvedValueOnce(callStream("sales_summary")).mockResolvedValueOnce(textStream("Sorry"));
    expect(await collect()).toEqual([{ type: "text", text: "Sorry" }]);
    const last = h.generate.mock.calls[1][0].contents.at(-1);
    expect(last.parts[0].functionResponse.response).toEqual({ error: "Invalid arguments." });
  });

  it("separates text from different rounds with a blank line", async () => {
    h.generate
      .mockResolvedValueOnce(chunks([{ text: "Checking." }, { functionCall: { id: "c1", name: "low_stock", args: {} } }]))
      .mockResolvedValueOnce(textStream("Result."));
    const texts = (await collect()).filter((e) => e.type === "text").map((e) => (e as { text: string }).text);
    expect(texts).toEqual(["Checking.", "\n\nResult."]);
  });

  it(`caps tool rounds at ${MAX_ADMIN_TOOL_ROUNDS}: the next request withholds tools and the loop ends`, async () => {
    h.generate.mockImplementation(async (arg: { config: { tools?: unknown } }) =>
      arg.config.tools ? callStream("low_stock", "loop") : textStream("Final answer"),
    );
    const events = await collect();
    // 6 rounds with tools, then one request without tools.
    expect(h.generate).toHaveBeenCalledTimes(MAX_ADMIN_TOOL_ROUNDS + 1);
    const withTools = h.generate.mock.calls.filter((c) => c[0].config.tools);
    expect(withTools).toHaveLength(MAX_ADMIN_TOOL_ROUNDS);
    expect(h.generate.mock.calls.at(-1)![0].config.tools).toBeUndefined();
    expect(h.execute).toHaveBeenCalledTimes(MAX_ADMIN_TOOL_ROUNDS);
    expect(events.at(-1)).toMatchObject({ type: "text", text: "Final answer" });
  });

  it("if the model still calls a tool after tools are withheld, it stops without running it", async () => {
    h.generate.mockImplementation(async () => callStream("low_stock", "loop"));
    await collect();
    expect(h.generate).toHaveBeenCalledTimes(MAX_ADMIN_TOOL_ROUNDS + 1);
    expect(h.execute).toHaveBeenCalledTimes(MAX_ADMIN_TOOL_ROUNDS);
  });

  it("a Gemini 429 gives the friendly busy text event (status or code)", async () => {
    for (const err of [Object.assign(new Error("quota"), { status: 429 }), Object.assign(new Error("quota"), { code: 429 })]) {
      h.generate.mockReset();
      h.generate.mockRejectedValueOnce(err);
      const events = await collect();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "text" });
      expect((events[0] as { text: string }).text).toMatch(/busy/i);
      expect(JSON.stringify(events)).not.toContain("quota");
    }
  });

  it("another Gemini failure gives the generic friendly text, prefixed by a break if text was already sent", async () => {
    h.generate.mockRejectedValueOnce(new Error("secret internals"));
    const first = await collect();
    expect((first[0] as { text: string }).text).toMatch(/couldn't respond/i);
    expect(JSON.stringify(first)).not.toContain("secret");

    h.generate.mockReset();
    h.generate
      .mockResolvedValueOnce(chunks([{ text: "Partial" }, { functionCall: { id: "c", name: "low_stock", args: {} } }]))
      .mockRejectedValueOnce(new Error("later failure"));
    const second = await collect();
    expect(second.at(-1)).toMatchObject({ type: "text" });
    expect((second.at(-1) as { text: string }).text.startsWith("\n\n")).toBe(true);
  });

  it("a tool executor that throws is reported as a friendly text event (never throws out of the stream)", async () => {
    h.execute.mockRejectedValueOnce(new Error("unexpected"));
    h.generate.mockResolvedValueOnce(callStream());
    const events = await collect();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "text" });
  });

  it("an aborted signal stops immediately without calling Gemini and without an error message", async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await collect({ signal: ac.signal })).toEqual([]);
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("an abort during the Gemini call is not reported as an error", async () => {
    const ac = new AbortController();
    h.generate.mockImplementationOnce(async () => {
      ac.abort();
      throw new Error("aborted");
    });
    expect(await collect({ signal: ac.signal })).toEqual([]);
  });

  it("the page path in the system prompt is sanitized", async () => {
    h.generate.mockResolvedValueOnce(textStream("x"));
    await collect({ path: "/admin/orders?q=a@b.co&status=paid" });
    const sys = h.generate.mock.calls[0][0].config.systemInstruction as string;
    expect(sys).toContain("/admin/orders?status=paid");
    expect(sys).not.toContain("a@b.co");
  });
});
