// D18: Resend over plain fetch; silent no-op unless RESEND_API_KEY and EMAIL_FROM are set.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));

import { getEmailSender } from "@/lib/email";
import { createResendSender } from "@/lib/email/resend";

const MSG = { to: "juan@example.com", subject: "Hi", html: "<p>hi</p>", text: "hi" };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.env = {};
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createResendSender", () => {
  it("POSTs to the Resend API with Bearer auth and the documented payload", async () => {
    await createResendSender({ apiKey: "re_key", from: "Pasabuy <o@x.com>" }).send(MSG);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_key");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({
      from: "Pasabuy <o@x.com>",
      to: ["juan@example.com"],
      subject: "Hi",
      html: "<p>hi</p>",
      text: "hi",
    });
  });

  it("includes reply_to only when configured", async () => {
    await createResendSender({ apiKey: "k", from: "f@x.com", replyTo: "help@x.com" }).send(MSG);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.reply_to).toBe("help@x.com");
  });

  it.each([400, 401, 422, 429, 500])("throws on HTTP %i without leaking the body, key or address", async (status) => {
    fetchMock.mockResolvedValue(new Response('{"message":"secret-detail juan@example.com re_key"}', { status }));
    const err = await createResendSender({ apiKey: "re_key", from: "f@x.com" })
      .send(MSG)
      .then(
        () => null,
        (e: Error) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain(String(status));
    expect(err!.message).not.toContain("secret-detail");
    expect(err!.message).not.toContain("juan@example.com");
    expect(err!.message).not.toContain("re_key");
  });

  it("propagates a network failure", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    await expect(createResendSender({ apiKey: "k", from: "f@x.com" }).send(MSG)).rejects.toThrow("network down");
  });

  it("sets a request timeout signal", async () => {
    await createResendSender({ apiKey: "k", from: "f@x.com" }).send(MSG);
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });
});

describe("getEmailSender", () => {
  it.each([
    ["neither key", {}],
    ["only RESEND_API_KEY", { RESEND_API_KEY: "k" }],
    ["only EMAIL_FROM", { EMAIL_FROM: "f@x.com" }],
  ])("returns null with %s", (_n, env) => {
    h.env = env;
    expect(getEmailSender()).toBeNull();
  });

  it("returns a sender wired to the env values when both are set", async () => {
    h.env = { RESEND_API_KEY: "re_env", EMAIL_FROM: "From <f@x.com>", EMAIL_REPLY_TO: "r@x.com" };
    const sender = getEmailSender();
    expect(sender).not.toBeNull();
    await sender!.send(MSG);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_env");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ from: "From <f@x.com>", reply_to: "r@x.com" });
  });

  it("never calls fetch when disabled", () => {
    getEmailSender();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
