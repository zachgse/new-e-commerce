// D18: real getEnv() handling of the Gmail variables.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE = {
  DATABASE_URL: "postgres://x",
  BETTER_AUTH_SECRET: "0123456789abcdef0123",
  BETTER_AUTH_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "g",
  GOOGLE_CLIENT_SECRET: "g",
  FACEBOOK_CLIENT_ID: "f",
  FACEBOOK_CLIENT_SECRET: "f",
};

async function envWith(extra: Record<string, string | undefined>) {
  vi.resetModules();
  for (const k of ["GMAIL_USER", "GMAIL_APP_PASSWORD", "EMAIL_REPLY_TO"]) vi.stubEnv(k, undefined as never);
  for (const [k, v] of Object.entries({ ...BASE, ...extra })) vi.stubEnv(k, v as string);
  return (await import("@/lib/env")).getEnv();
}

beforeEach(() => vi.unstubAllEnvs());
afterEach(() => vi.unstubAllEnvs());

describe("getEnv Gmail variables", () => {
  it("strips all whitespace from the app password (Google shows it in groups)", async () => {
    const env = await envWith({ GMAIL_APP_PASSWORD: "abcd efgh\tijkl\n mnop " });
    expect(env.GMAIL_APP_PASSWORD).toBe("abcdefghijklmnop");
  });

  it.each([["empty", ""], ["whitespace-only", "   \t "]])("treats an %s app password as unset", async (_n, v) => {
    const env = await envWith({ GMAIL_APP_PASSWORD: v });
    expect(env.GMAIL_APP_PASSWORD).toBeUndefined();
  });

  it("treats an empty GMAIL_USER as unset and trims a padded one", async () => {
    expect((await envWith({ GMAIL_USER: "" })).GMAIL_USER).toBeUndefined();
    expect((await envWith({ GMAIL_USER: "  shop@gmail.com " })).GMAIL_USER).toBe("shop@gmail.com");
  });

  it("does not throw on a malformed GMAIL_USER", async () => {
    await expect(envWith({ GMAIL_USER: "not-an-email" })).resolves.toMatchObject({ GMAIL_USER: "not-an-email" });
  });

  it("leaves everything unset when nothing is configured", async () => {
    const env = await envWith({});
    expect(env.GMAIL_USER).toBeUndefined();
    expect(env.GMAIL_APP_PASSWORD).toBeUndefined();
    expect(env.EMAIL_REPLY_TO).toBeUndefined();
  });
});
