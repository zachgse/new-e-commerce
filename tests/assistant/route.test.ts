// POST /api/assistant: config, body validation, rate limit, streaming.
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getEnv: vi.fn(), stream: vi.fn() }));
vi.mock("@/lib/env", () => ({ getEnv: h.getEnv }));
vi.mock("@/features/assistant/service", () => ({ streamAssistantReply: h.stream }));

import { POST } from "@/app/api/assistant/route";

// The route owns a private limiter, so each test uses its own client IP.
let seq = 0;
let ip = "";
function fresh(env: Record<string, unknown> = { GEMINI_API_KEY: "key", GEMINI_MODEL: "gm" }) {
  ip = `10.1.0.${++seq}`;
  h.getEnv.mockReset();
  h.getEnv.mockReturnValue(env);
  h.stream.mockReset();
  h.stream.mockImplementation(async function* () {
    yield "Hello ";
    yield "world";
  });
}
const body = { messages: [{ role: "user", text: "hi" }] };
const post = (raw: string | object, clientIp = ip) =>
  POST(
    new Request("http://x/api/assistant", {
      method: "POST",
      headers: { "x-forwarded-for": clientIp },
      body: typeof raw === "string" ? raw : JSON.stringify(raw),
    }),
  );

describe("POST /api/assistant", () => {
  it("returns 503 when GEMINI_API_KEY is missing", async () => {
    fresh({ GEMINI_API_KEY: undefined, GEMINI_MODEL: "gm" });
    const res = await post(body);
    expect(res.status).toBe(503);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("returns 503 when env validation throws", async () => {
    fresh();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.getEnv.mockImplementation(() => {
      throw new Error("bad env");
    });
    expect((await post(body)).status).toBe(503);
    spy.mockRestore();
  });

  it("returns 400 for invalid JSON", async () => {
    fresh();
    expect((await post("{not json")).status).toBe(400);
  });

  it("returns 400 for an invalid body", async () => {
    fresh();
    expect((await post({})).status).toBe(400);
    expect((await post({ messages: [] })).status).toBe(400);
    expect((await post({ messages: [{ role: "model", text: "x" }] })).status).toBe(400);
    expect((await post({ messages: [{ role: "user", text: "" }] })).status).toBe(400);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("returns 400 for a body over 64KB", async () => {
    fresh();
    const res = await post(JSON.stringify({ messages: [{ role: "user", text: "a" }], pad: "x".repeat(65_000) }));
    expect(res.status).toBe(400);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("streams text/plain with the service output and passes key/model", async () => {
    fresh();
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toBe("Hello world");
    expect(h.stream).toHaveBeenCalledWith(body.messages, {
      apiKey: "key",
      model: "gm",
      signal: expect.any(AbortSignal),
    });
  });

  it("returns 400 when Content-Length declares more than 64000 bytes", async () => {
    fresh();
    const res = await POST(
      new Request("http://x/api/assistant", {
        method: "POST",
        headers: { "x-forwarded-for": ip, "content-length": "64001" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(400);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("measures the body cap in bytes: <64000 chars but >64000 bytes is rejected", async () => {
    fresh();
    const raw = JSON.stringify({ ...body, pad: "é".repeat(33_000) });
    expect(raw.length).toBeLessThan(64_000);
    expect(new TextEncoder().encode(raw).byteLength).toBeGreaterThan(64_000);
    expect((await post(raw)).status).toBe(400);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("rate limits the 21st request per IP with Retry-After, per-IP only", async () => {
    fresh();
    for (let i = 0; i < 20; i++) expect((await post(body)).status).toBe(200);
    const res = await post(body);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await post(body, `other-${ip}`)).status).toBe(200);
  });
});
