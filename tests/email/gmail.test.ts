// D18: customer order emails via Gmail SMTP (nodemailer). Disabled unless GMAIL_USER and GMAIL_APP_PASSWORD are both set.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  sendMail: vi.fn(),
  createTransport: vi.fn(),
}));

vi.mock("nodemailer", () => {
  h.createTransport.mockImplementation(() => ({ sendMail: h.sendMail }));
  return { default: { createTransport: h.createTransport } };
});

import { createGmailSender } from "@/lib/email/gmail";

const MSG = { to: "juan@example.com", subject: "Hi", html: "<p>hi</p>", text: "hi" };
const CFG = { user: "shop@gmail.com", appPassword: "abcdabcdabcdabcd" };

async function failure(thrown: unknown): Promise<Error> {
  h.sendMail.mockRejectedValue(thrown);
  const e = await createGmailSender(CFG).send(MSG).then(
    () => null,
    (x: Error) => x,
  );
  expect(e).toBeInstanceOf(Error);
  return e!;
}

beforeEach(() => {
  h.sendMail.mockReset();
  h.sendMail.mockResolvedValue({});
  h.createTransport.mockClear();
});

describe("createGmailSender transport", () => {
  it("builds an SMTPS transport to smtp.gmail.com with auth, timeouts and file/url access disabled", () => {
    createGmailSender(CFG);
    expect(h.createTransport).toHaveBeenCalledTimes(1);
    expect(h.createTransport).toHaveBeenCalledWith({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: "shop@gmail.com", pass: "abcdabcdabcdabcd" },
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 5_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  });
});

describe("createGmailSender mail fields", () => {
  it("sends From as Pasabuy + the Gmail account, with the message fields", async () => {
    await createGmailSender(CFG).send(MSG);
    expect(h.sendMail).toHaveBeenCalledTimes(1);
    expect(h.sendMail).toHaveBeenCalledWith({
      from: { name: "Pasabuy", address: "shop@gmail.com" },
      to: "juan@example.com",
      subject: "Hi",
      html: "<p>hi</p>",
      text: "hi",
    });
  });

  it("omits replyTo when not configured", async () => {
    await createGmailSender(CFG).send(MSG);
    expect(h.sendMail.mock.calls[0][0]).not.toHaveProperty("replyTo");
  });

  it("includes replyTo when configured", async () => {
    await createGmailSender({ ...CFG, replyTo: "help@x.com" }).send(MSG);
    expect(h.sendMail.mock.calls[0][0].replyTo).toBe("help@x.com");
  });
});

describe("createGmailSender errors", () => {
  it("reports code and responseCode, and adds the EAUTH hint", async () => {
    const e = await failure(Object.assign(new Error("535 bad creds"), { code: "EAUTH", responseCode: 535 }));
    expect(e.message).toBe(
      "Gmail SMTP send failed (code EAUTH, response 535): check GMAIL_USER and GMAIL_APP_PASSWORD",
    );
  });

  it("omits the EAUTH hint and response for other codes", async () => {
    const e = await failure(Object.assign(new Error("x"), { code: "ETIMEDOUT" }));
    expect(e.message).toBe("Gmail SMTP send failed (code ETIMEDOUT)");
  });

  it("never leaks the recipient, password, or raw server response, and sets no cause", async () => {
    const e = await failure(
      Object.assign(new Error("Invalid login: 535 juan@example.com abcdabcdabcdabcd"), {
        code: "EAUTH",
        responseCode: 535,
        response: "535-5.7.8 Username and Password not accepted juan@example.com",
        command: "AUTH PLAIN",
      }),
    );
    for (const secret of ["juan@example.com", "abcdabcdabcdabcd", "Username and Password", "Invalid login", "AUTH PLAIN"]) {
      expect(e.message).not.toContain(secret);
    }
    expect(e.cause).toBeUndefined();
    expect("cause" in e).toBe(false);
  });

  it("does not trust a code that is not a short identifier", async () => {
    const e = await failure(Object.assign(new Error("x"), { code: "juan@example.com" }));
    expect(e.message).toBe("Gmail SMTP send failed (code UNKNOWN)");
  });

  it.each([
    ["a string", "boom juan@example.com"],
    ["null", null],
    ["undefined", undefined],
    ["a number", 42],
    ["a plain object", { code: 5, responseCode: "x" }],
  ])("handles a non-Error throw (%s)", async (_n, thrown) => {
    const e = await failure(thrown);
    expect(e.message).toBe("Gmail SMTP send failed (code UNKNOWN)");
  });
});

describe("createGmailSender overall deadline (8s)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects at 8s and not before when sendMail never settles, without leaking address or password", async () => {
    h.sendMail.mockReturnValue(new Promise(() => {}));
    let settled: Error | null = null;
    const p = createGmailSender(CFG)
      .send(MSG)
      .catch((e: Error) => {
        settled = e;
      });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled).toBeInstanceOf(Error);
    const e = settled as unknown as Error;
    expect(e.message).toBe("Gmail SMTP send failed (code ETIMEDOUT)");
    expect(e.message).not.toContain("juan@example.com");
    expect(e.message).not.toContain(CFG.appPassword);
    expect(e.cause).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the deadline timer after success", async () => {
    h.sendMail.mockResolvedValue({});
    await createGmailSender(CFG).send(MSG);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the deadline timer after failure", async () => {
    h.sendMail.mockRejectedValue(Object.assign(new Error("x"), { code: "ECONNECTION" }));
    await expect(createGmailSender(CFG).send(MSG)).rejects.toThrow("ECONNECTION");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a sendMail rejection arriving after the deadline causes no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on("unhandledRejection", onUnhandled);
    try {
      let rejectLate!: (e: Error) => void;
      h.sendMail.mockReturnValue(new Promise((_, rej) => (rejectLate = rej)));
      const p = createGmailSender(CFG).send(MSG);
      const caught = p.then(() => new Error("resolved"), (e: Error) => e);
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await caught).message).toContain("ETIMEDOUT");
      rejectLate(Object.assign(new Error("late juan@example.com"), { code: "ECONNRESET" }));
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      await new Promise((r) => setImmediate(r));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
