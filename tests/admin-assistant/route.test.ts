// POST /api/admin/assistant (D14, AI-01..AI-07): auth, config, validation, rate limit, NDJSON stream.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getEnv: vi.fn(),
  generate: vi.fn(),
  execute: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireAdmin: h.requireAdmin }));
vi.mock("@/lib/env", () => ({ getEnv: h.getEnv }));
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

import { POST } from "@/app/api/admin/assistant/route";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";

type P = Record<string, unknown>;
async function* chunks(...parts: P[][]) {
  for (const p of parts) yield { candidates: [{ content: { parts: p } }] };
}

let seq = 0;
let adminId = "";
const body = { messages: [{ role: "user", text: "top products this week" }], path: "/admin/orders?status=pending" };
const post = (raw: string | object, headers: Record<string, string> = {}) =>
  POST(
    new Request("http://x/api/admin/assistant", {
      method: "POST",
      headers,
      body: typeof raw === "string" ? raw : JSON.stringify(raw),
    }),
  );

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // The route owns a private limiter keyed by admin id, so each test gets a fresh admin.
  adminId = `admin-${++seq}`;
  for (const m of Object.values(h)) m.mockReset();
  h.requireAdmin.mockImplementation(async () => ({ id: adminId, role: "admin", status: "active" }));
  h.getEnv.mockReturnValue({ GEMINI_API_KEY: "key", GEMINI_MODEL: "gm" });
  h.generate.mockImplementation(async () => chunks([{ text: "ok" }]));
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

const readEvents = async (res: Response) =>
  (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as P);

describe("authentication and authorization (AI-01)", () => {
  it("401 JSON when unauthenticated, before anything else runs", async () => {
    h.requireAdmin.mockRejectedValue(new UnauthorizedError());
    const res = await post(body);
    expect(res.status).toBe(401);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(h.getEnv).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("403 JSON for a signed-in customer", async () => {
    h.requireAdmin.mockRejectedValue(new ForbiddenError());
    const res = await post(body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("401/403 do not consume the rate limit and do not depend on the body", async () => {
    h.requireAdmin.mockRejectedValue(new UnauthorizedError());
    for (let i = 0; i < 40; i++) expect((await post("not json")).status).toBe(401);
  });

  it("500 (not a redirect, no detail) when the auth check fails unexpectedly", async () => {
    h.requireAdmin.mockRejectedValue(new Error("db down: secret detail"));
    const res = await post(body);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});

describe("configuration and validation", () => {
  it("503 when GEMINI_API_KEY is missing", async () => {
    h.getEnv.mockReturnValue({ GEMINI_API_KEY: undefined, GEMINI_MODEL: "gm" });
    expect((await post(body)).status).toBe(503);
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("503 when env validation throws", async () => {
    h.getEnv.mockImplementation(() => {
      throw new Error("bad env");
    });
    expect((await post(body)).status).toBe(503);
  });

  it("400 for invalid JSON and for an invalid shape", async () => {
    expect((await post("{not json")).status).toBe(400);
    expect((await post("")).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ path: "/admin" })).status).toBe(400);
    expect((await post({ messages: [], path: "/admin" })).status).toBe(400);
    expect((await post({ messages: [{ role: "user", text: "" }], path: "/admin" })).status).toBe(400);
    expect((await post({ messages: [{ role: "model", text: "x" }], path: "/admin" })).status).toBe(400); // last must be user
    expect((await post({ messages: body.messages })).status).toBe(400); // path required
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("400 when the path does not start with /admin", async () => {
    for (const path of ["/", "/orders", "/administrator", "admin", "https://evil.test/admin", "//evil.test", "/admin\n", "/admin " + "x".repeat(10), "/admin/" + "a".repeat(300)]) {
      expect((await post({ ...body, path })).status).toBe(400);
    }
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("accepts /admin, /admin/…, /admin?… as the path", async () => {
    for (const path of ["/admin", "/admin/orders", "/admin?x=1", "/admin/orders?status=pending"]) {
      const res = await post({ ...body, path });
      expect(res.status).toBe(200);
      await res.text();
    }
  });

  it("400 for a body over 64KB (bytes) and for a Content-Length over the cap", async () => {
    expect((await post({ ...body, pad: "x".repeat(65_000) })).status).toBe(400);
    const raw = JSON.stringify({ ...body, pad: "é".repeat(33_000) });
    expect(raw.length).toBeLessThan(64_000);
    expect((await post(raw)).status).toBe(400);
    expect((await post(body, { "content-length": "64001" })).status).toBe(400);
    expect(h.generate).not.toHaveBeenCalled();
  });
});

describe("rate limit (AI-01)", () => {
  it("429 with Retry-After after 30 requests for the same admin; a different admin is unaffected", async () => {
    const mine = adminId;
    for (let i = 0; i < 30; i++) {
      const res = await post(body);
      expect(res.status).toBe(200);
      await res.text();
    }
    const limited = await post(body);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(await limited.json()).toEqual({ error: "Too many requests" });

    // The same admin stays limited regardless of IP headers (keyed by user id, not IP).
    expect((await post(body, { "x-forwarded-for": "9.9.9.9" })).status).toBe(429);

    adminId = `other-${mine}`;
    expect((await post(body)).status).toBe(200);
  });
});

describe("streaming (AI-05)", () => {
  it("streams NDJSON with text and table events and sets safe headers", async () => {
    const table = { title: "Categories", columns: [{ key: "name", label: "Category", type: "text" }], rows: [{ name: "Snacks" }] };
    h.execute.mockResolvedValue({ table, model: { categories: [] } });
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "list_categories", args: {} } }]))
      .mockResolvedValueOnce(chunks([{ text: "Here are " }], [{ text: "your categories." }]));

    const res = await post(body);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/x-ndjson");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const events = await readEvents(res);
    expect(events).toEqual([
      { type: "table", id: "t1", ...table },
      { type: "text", text: "Here are " },
      { type: "text", text: "your categories." },
    ]);
    // The tool ran as the authenticated admin.
    expect(h.execute).toHaveBeenCalledWith("list_categories", {}, {
      admin: expect.objectContaining({ id: adminId, role: "admin" }),
      db: undefined,
      requestText: "top products this week",
    });
  });

  it("the model never receives table rows: only the toModel projection", async () => {
    h.execute.mockResolvedValue({
      table: { title: "T", columns: [{ key: "email", label: "Email", type: "text" }], rows: [{ email: "private@example.com" }] },
      model: { orders: [{ orderNumber: "PB-000001" }] },
    });
    h.generate
      .mockResolvedValueOnce(chunks([{ functionCall: { id: "c1", name: "find_orders", args: {} } }]))
      .mockResolvedValueOnce(chunks([{ text: "done" }]));
    await (await post(body)).text();
    expect(JSON.stringify(h.generate.mock.calls[1][0].contents)).not.toContain("private@example.com");
    expect(JSON.stringify(h.generate.mock.calls[1][0].contents)).toContain("PB-000001");
  });

  it("the 7 read + 9 propose tools are declared to Gemini (nothing for users, roles, Maya payments or images)", async () => {
    await (await post(body)).text();
    const cfg = h.generate.mock.calls[0][0];
    expect(cfg.model).toBe("gm");
    const decls = cfg.config.tools.flatMap((t: { functionDeclarations: { name: string }[] }) => t.functionDeclarations);
    const names: string[] = decls.map((d: { name: string }) => d.name);
    expect([...names].sort()).toEqual(
      [
        "find_orders",
        "find_products",
        "list_categories",
        "low_stock",
        "orders_breakdown",
        "sales_summary",
        "top_products",
        "propose_create_category",
        "propose_update_category",
        "propose_set_category_status",
        "propose_create_product",
        "propose_update_product",
        "propose_set_product_status",
        "propose_set_order_status",
        "propose_cancel_orders",
        "propose_set_cod_payment_status",
      ].sort(),
    );
    expect(names).toHaveLength(16);
    // AI-12: no tool for users/roles, Maya payment status or images; every write is a proposal.
    for (const n of names) expect(n).not.toMatch(/user|role|maya|stripe|image|refund|delete|sql/);
    for (const n of names.filter((x) => !/^(find_|list_|low_|orders_|sales_|top_)/.test(x))) {
      expect(n.startsWith("propose_")).toBe(true);
    }
    expect(cfg.config.tools).toHaveLength(1);
  });

  it("sends the sanitized page path (no free text) in the system instruction", async () => {
    await (await post({ ...body, path: "/admin/orders?q=someone@x.com&status=pending" })).text();
    const sys = h.generate.mock.calls[0][0].config.systemInstruction as string;
    expect(sys).toContain("/admin/orders?status=pending");
    expect(sys).not.toContain("someone@x.com");
  });

  it("a Gemini failure becomes a friendly text event, not a 5xx", async () => {
    h.generate.mockRejectedValue(new Error("boom"));
    const res = await post(body);
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "text" });
    expect(String(events[0].text)).not.toContain("boom");
  });
});
