// streamAssistantReply with @google/genai and the catalog service mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ generate: vi.fn(), search: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContentStream: h.generate };
  },
  Type: { OBJECT: "OBJECT", STRING: "STRING" },
}));
vi.mock("@/features/products/services/catalog-service", () => ({ searchProducts: h.search }));

import { streamAssistantReply } from "@/features/assistant/service";

type P = Record<string, unknown>;
async function* chunks(...parts: P[][]) {
  for (const p of parts) yield { candidates: [{ content: { parts: p } }] };
}
const textStream = (...t: string[]) => chunks(...t.map((x) => [{ text: x }]));
const callStream = (query: unknown, id = "c1") =>
  chunks([{ functionCall: { id, name: "search_products", args: { query } } }]);

const cfg = { apiKey: "k", model: "m" };
const msgs = [{ role: "user" as const, text: "hi" }];
async function collect(): Promise<string[]> {
  const out: string[] = [];
  for await (const c of streamAssistantReply(msgs, cfg)) out.push(c);
  return out;
}

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.generate.mockReset();
  h.search.mockReset();
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

describe("streamAssistantReply", () => {
  it("yields plain text chunks and passes model/tools on the first call", async () => {
    h.generate.mockResolvedValueOnce(textStream("Hel", "lo"));
    expect(await collect()).toEqual(["Hel", "lo"]);
    expect(h.generate).toHaveBeenCalledTimes(1);
    const arg = h.generate.mock.calls[0][0];
    expect(arg.model).toBe("m");
    expect(arg.config.tools).toBeDefined();
  });

  it("skips thought parts", async () => {
    h.generate.mockResolvedValueOnce(chunks([{ text: "thinking", thought: true }, { text: "answer" }]));
    expect(await collect()).toEqual(["answer"]);
  });

  it("runs search_products, returns only name/slug/price/url, then streams the final text", async () => {
    h.search.mockResolvedValue([
      { id: "uuid", name: "Shoe", slug: "shoe", priceCents: 150000, stock: 5, description: "d", image: "/i.png" },
    ]);
    h.generate
      .mockResolvedValueOnce(callStream("  running shoes  "))
      .mockResolvedValueOnce(textStream("Found one"));
    expect(await collect()).toEqual(["Found one"]);

    expect(h.search).toHaveBeenCalledWith("running shoes", 6);
    const contents = h.generate.mock.calls[1][0].contents;
    const fr = contents[contents.length - 1];
    expect(fr.role).toBe("user");
    const resp = fr.parts[0].functionResponse;
    expect(resp.name).toBe("search_products");
    expect(resp.id).toBe("c1");
    expect(Object.keys(resp.response.products[0]).sort()).toEqual(["name", "price", "slug", "url"]);
    expect(resp.response.products[0].url).toBe("/products/shoe");
    expect(resp.response.products[0].price).toContain("1,500");
    // model's function call turn precedes the response
    expect(contents[contents.length - 2].role).toBe("model");
  });

  it("does not search for a too-short query", async () => {
    h.generate.mockResolvedValueOnce(callStream("a")).mockResolvedValueOnce(textStream("ok"));
    await collect();
    expect(h.search).not.toHaveBeenCalled();
    const contents = h.generate.mock.calls[1][0].contents;
    expect(contents.at(-1).parts[0].functionResponse.response.products).toEqual([]);
  });

  it("answers an unknown tool with an error response", async () => {
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "x", name: "delete_all", args: {} } }]))
      .mockResolvedValueOnce(textStream("ok"));
    await collect();
    const contents = h.generate.mock.calls[1][0].contents;
    expect(contents.at(-1).parts[0].functionResponse.response).toEqual({ error: "Unknown tool" });
    expect(h.search).not.toHaveBeenCalled();
  });

  it("caps tool rounds: the 4th call has no tools", async () => {
    h.search.mockResolvedValue([]);
    h.generate
      .mockResolvedValueOnce(callStream("shoes"))
      .mockResolvedValueOnce(callStream("shoes"))
      .mockResolvedValueOnce(callStream("shoes"))
      .mockResolvedValueOnce(textStream("final"));
    expect(await collect()).toEqual(["final"]);
    expect(h.generate).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 3; i++) expect(h.generate.mock.calls[i][0].config.tools).toBeDefined();
    expect(h.generate.mock.calls[3][0].config.tools).toBeUndefined();
  });

  it("never loops past 4 calls even if the model keeps calling tools", async () => {
    h.search.mockResolvedValue([]);
    h.generate.mockImplementation(async () => callStream("shoes"));
    await collect();
    expect(h.generate).toHaveBeenCalledTimes(4);
  });

  it("yields a friendly message when Gemini throws", async () => {
    h.generate.mockRejectedValueOnce(new Error("boom"));
    expect(await collect()).toEqual(["Sorry, I couldn't respond right now. Please try again in a moment."]);
  });

  it("yields the busy message on status 429", async () => {
    h.generate.mockRejectedValueOnce(Object.assign(new Error("quota"), { status: 429 }));
    expect(await collect()).toEqual(["The assistant is busy at the moment. Please try again in a minute."]);
  });

  it("yields the friendly message when the stream fails mid-way", async () => {
    async function* bad() {
      yield { candidates: [{ content: { parts: [{ text: "part" }] } }] };
      throw new Error("midstream");
    }
    h.generate.mockResolvedValueOnce(bad());
    const out = await collect();
    expect(out[0]).toBe("part");
    expect(out[1]).toMatch(/couldn't respond/);
  });

  it("returns { error: 'Tool failed' } when the tool throws and continues", async () => {
    h.search.mockRejectedValue(new Error("db down"));
    h.generate.mockResolvedValueOnce(callStream("shoes")).mockResolvedValueOnce(textStream("sorry"));
    expect(await collect()).toEqual(["sorry"]);
    const contents = h.generate.mock.calls[1][0].contents;
    expect(contents.at(-1).parts[0].functionResponse.response).toEqual({ error: "Tool failed" });
  });

  describe("abort signal", () => {
    async function collectWith(signal: AbortSignal): Promise<string[]> {
      const out: string[] = [];
      for await (const c of streamAssistantReply(msgs, { ...cfg, signal })) out.push(c);
      return out;
    }

    it("forwards the signal as config.abortSignal", async () => {
      const ac = new AbortController();
      h.generate.mockResolvedValueOnce(textStream("hi"));
      await collectWith(ac.signal);
      expect(h.generate.mock.calls[0][0].config.abortSignal).toBe(ac.signal);
    });

    it("makes no Gemini call when already aborted, and stays silent", async () => {
      const ac = new AbortController();
      ac.abort();
      expect(await collectWith(ac.signal)).toEqual([]);
      expect(h.generate).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it("stops mid-stream on abort with no console.error and no friendly text", async () => {
      const ac = new AbortController();
      async function* s() {
        yield { candidates: [{ content: { parts: [{ text: "one" }] } }] };
        ac.abort();
        yield { candidates: [{ content: { parts: [{ text: "two" }] } }] };
      }
      h.generate.mockResolvedValueOnce(s());
      expect(await collectWith(ac.signal)).toEqual(["one"]);
      expect(errSpy).not.toHaveBeenCalled();
    });

    it("returns silently when Gemini throws after abort", async () => {
      const ac = new AbortController();
      h.generate.mockImplementationOnce(async () => {
        ac.abort();
        throw new Error("AbortError");
      });
      expect(await collectWith(ac.signal)).toEqual([]);
      expect(errSpy).not.toHaveBeenCalled();
    });

    it("abort right after a tool-call round prevents the tool run and the next call", async () => {
      const ac = new AbortController();
      async function* s() {
        yield {
          candidates: [
            { content: { parts: [{ functionCall: { id: "c", name: "search_products", args: { query: "shoes" } } }] } },
          ],
        };
        ac.abort();
      }
      h.search.mockResolvedValue([]);
      h.generate.mockResolvedValueOnce(s()).mockResolvedValueOnce(textStream("never"));
      expect(await collectWith(ac.signal)).toEqual([]);
      expect(h.generate).toHaveBeenCalledTimes(1);
      expect(h.search).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it("abort during a tool run prevents the next round", async () => {
      const ac = new AbortController();
      h.search.mockImplementation(async () => {
        ac.abort();
        return [];
      });
      h.generate.mockResolvedValueOnce(callStream("shoes")).mockResolvedValueOnce(textStream("never"));
      expect(await collectWith(ac.signal)).toEqual([]);
      expect(h.generate).toHaveBeenCalledTimes(1);
      expect(errSpy).not.toHaveBeenCalled();
    });
  });
});
