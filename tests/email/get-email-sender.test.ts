// D18: getEmailSender wiring and the one-time "disabled" warning.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  createGmailSender: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ getEnv: () => h.env }));
vi.mock("@/lib/email/gmail", () => ({ createGmailSender: h.createGmailSender }));

async function load() {
  vi.resetModules();
  return (await import("@/lib/email")).getEmailSender;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.env = {};
  h.createGmailSender.mockReset();
  h.createGmailSender.mockReturnValue({ send: vi.fn() });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe("getEmailSender", () => {
  it.each([
    ["neither variable", {}],
    ["only GMAIL_USER", { GMAIL_USER: "shop@gmail.com" }],
    ["only GMAIL_APP_PASSWORD", { GMAIL_APP_PASSWORD: "abcdabcdabcdabcd" }],
  ])("returns null with %s", async (_n, env) => {
    h.env = env;
    const getEmailSender = await load();
    expect(getEmailSender()).toBeNull();
    expect(h.createGmailSender).not.toHaveBeenCalled();
  });

  it("warns exactly once per process, naming both variables and no values", async () => {
    h.env = { GMAIL_USER: "shop@gmail.com" };
    const getEmailSender = await load();
    getEmailSender();
    getEmailSender();
    getEmailSender();
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("GMAIL_USER");
    expect(msg).toContain("GMAIL_APP_PASSWORD");
    expect(msg).not.toContain("shop@gmail.com");
  });

  it("does not warn when enabled", async () => {
    h.env = { GMAIL_USER: "shop@gmail.com", GMAIL_APP_PASSWORD: "abcdabcdabcdabcd" };
    const getEmailSender = await load();
    getEmailSender();
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns a sender wired to the env values when both are set", async () => {
    h.env = { GMAIL_USER: "shop@gmail.com", GMAIL_APP_PASSWORD: "abcdabcdabcdabcd", EMAIL_REPLY_TO: "r@x.com" };
    const getEmailSender = await load();
    expect(getEmailSender()).not.toBeNull();
    expect(h.createGmailSender).toHaveBeenCalledWith({
      user: "shop@gmail.com",
      appPassword: "abcdabcdabcdabcd",
      replyTo: "r@x.com",
    });
  });
});
