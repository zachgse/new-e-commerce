// D18: the real nodemailer builds the message we hand it, with no network.
import nodemailer from "nodemailer";
import { describe, expect, it } from "vitest";

describe("nodemailer message building (jsonTransport, no network)", () => {
  it("accepts the From object shape and produces the expected envelope and fields", async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const info = await transport.sendMail({
      from: { name: "Pasabuy", address: "shop@gmail.com" },
      to: "juan@example.com",
      subject: "Order paid",
      html: "<p>hi</p>",
      text: "hi",
      replyTo: "help@x.com",
    });
    expect(info.envelope).toEqual({ from: "shop@gmail.com", to: ["juan@example.com"] });
    const msg = JSON.parse(info.message as string);
    expect(msg.from).toEqual({ address: "shop@gmail.com", name: "Pasabuy" });
    expect(msg.to).toEqual([{ address: "juan@example.com", name: "" }]);
    expect(msg.replyTo).toEqual([{ address: "help@x.com", name: "" }]);
    expect(msg.subject).toBe("Order paid");
    expect(msg.html).toBe("<p>hi</p>");
    expect(msg.text).toBe("hi");
  });

  it("renders a From header of the form Pasabuy <address> via streamTransport", async () => {
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
    const info = await transport.sendMail({
      from: { name: "Pasabuy", address: "shop@gmail.com" },
      to: "juan@example.com",
      subject: "Hi",
      text: "hi",
    });
    expect(info.message.toString()).toMatch(/^From: Pasabuy <shop@gmail\.com>$/m);
  });
});
