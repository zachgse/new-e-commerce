// streamAdminAssistantReply with the REAL executeTool and a PGlite db: a propose tool call
// yields a {type:"proposal"} event (AI-08). Gemini is mocked.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/lib/db/testing";

const h = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@google/genai", async (orig) => ({
  ...(await orig<typeof import("@google/genai")>()),
  GoogleGenAI: class {
    models = { generateContentStream: h.generate };
  },
}));

import { streamAdminAssistantReply } from "@/features/admin-assistant/service";
import { assistantEventSchema, type AssistantEvent } from "@/features/admin-assistant/protocol";
import type { AppUser } from "@/lib/auth/session";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb } from "../helpers/orders";
import { allProposals, mkAdmin } from "../helpers/assistant";

type P = Record<string, unknown>;
async function* chunks(...parts: P[][]) {
  for (const p of parts) yield { candidates: [{ content: { parts: p } }] };
}

let db: TestDb;
let close: () => Promise<void>;
let admin: AppUser;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => {
  await close();
});
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await truncateAll(db);
  admin = await mkAdmin(db);
  h.generate.mockReset();
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

async function collect(text: string): Promise<AssistantEvent[]> {
  const out: AssistantEvent[] = [];
  const msgs = [{ role: "user" as const, text }];
  for await (const e of streamAdminAssistantReply(msgs, { apiKey: "k", model: "m", admin, path: "/admin" }, { db: asDb(db) })) out.push(e);
  return out;
}

describe("proposal events", () => {
  it("a propose tool call yields a proposal event whose rows have no `expected`; the model gets only the receipt", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await insertProduct(db, { slug: "chips", name: "Chips", categoryId: c.id, stock: 5 });
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "propose_update_product", args: { items: [{ product: "chips", stock: 9 }] } } }]))
      .mockResolvedValueOnce(chunks([{ text: "Please confirm the card." }]));

    const events = await collect("set chips stock to 9");
    expect(events.map((e) => e.type)).toEqual(["proposal", "text"]);
    const ev = events[0] as Extract<AssistantEvent, { type: "proposal" }>;
    expect(ev).toMatchObject({ kind: "update_product", rows: [{ rowId: "r1", entity: "product", changes: { stock: { from: 5, to: 9 } } }] });
    for (const r of ev.rows) expect(r).not.toHaveProperty("expected");
    expect(JSON.stringify(ev)).not.toContain("expected");
    expect(assistantEventSchema.safeParse(ev).success).toBe(true);

    // The stored proposal matches the event and keeps `expected` server-side.
    const stored = await allProposals(db);
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(ev.id);
    expect(stored[0].rows[0].expected).toMatchObject({ stock: 5, status: "active" });
    expect(stored[0].requestText).toBe("set chips stock to 9");
    expect(stored[0].status).toBe("proposed");

    // What Gemini receives back is the receipt only.
    const fr = h.generate.mock.calls[1][0].contents.at(-1).parts[0].functionResponse;
    expect(Object.keys(fr.response).sort()).toEqual(["note", "proposalId", "rowCount", "summary"]);
    expect(fr.response.proposalId).toBe(ev.id);
    expect(JSON.stringify(h.generate.mock.calls[1][0].contents)).not.toContain('"expected"');
  });

  it("a failed propose call yields no proposal event and no row; the error goes back to the model", async () => {
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "propose_set_product_status", args: { products: ["nope"], status: "inactive" } } }]))
      .mockResolvedValueOnce(chunks([{ text: "I couldn't find it." }]));
    const events = await collect("deactivate nope");
    expect(events.map((e) => e.type)).toEqual(["text"]);
    expect(await allProposals(db)).toHaveLength(0);
    const fr = h.generate.mock.calls[1][0].contents.at(-1).parts[0].functionResponse;
    expect(String(fr.response.error)).toMatch(/No product matches/);
  });

  it("the stored request text is the admin's LATEST message, capped at 1000 characters", async () => {
    await insertCategory(db, { name: "Snacks", slug: "snacks" });
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "propose_create_category", args: { name: "Candy" } } }]))
      .mockResolvedValueOnce(chunks([{ text: "ok" }]));
    await collect("y".repeat(1000));
    expect((await allProposals(db))[0].requestText).toBe("y".repeat(1000));
  });

  it("a propose tool run for a non-admin stores nothing (service-level check)", async () => {
    admin = { ...admin, role: "customer" } as AppUser;
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "propose_create_category", args: { name: "Candy" } } }]))
      .mockResolvedValueOnce(chunks([{ text: "no" }]));
    const events = await collect("create candy");
    expect(events.map((e) => e.type)).toEqual(["text"]);
    expect(await allProposals(db)).toHaveLength(0);
  });
});
