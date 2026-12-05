// Assistant request schema: trimming, length bounds, history cap, role rules.
import { describe, expect, it } from "vitest";
import { assistantRequestSchema } from "@/features/assistant/schemas";

const parse = (messages: unknown) => assistantRequestSchema.safeParse({ messages });
const user = (text: string) => ({ role: "user", text });

describe("assistantRequestSchema", () => {
  it("accepts a single user message and trims text", () => {
    const r = parse([user("  hello  ")]);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.messages[0].text).toBe("hello");
  });

  it("rejects empty and whitespace-only text", () => {
    expect(parse([user("")]).success).toBe(false);
    expect(parse([user("   ")]).success).toBe(false);
  });

  it("enforces the 2000 character boundary", () => {
    expect(parse([user("a".repeat(2000))]).success).toBe(true);
    expect(parse([user("a".repeat(2001))]).success).toBe(false);
  });

  it("allows model messages up to 8000 chars but not 8001", () => {
    const model = (n: number) => [user("hi"), { role: "model", text: "a".repeat(n) }, user("more")];
    expect(parse(model(8000)).success).toBe(true);
    expect(parse(model(8001)).success).toBe(false);
  });

  it("still rejects a user message of 2001 chars in a longer history", () => {
    expect(parse([user("a".repeat(2001)), { role: "model", text: "ok" }, user("x")]).success).toBe(false);
  });

  it("rejects an empty array and a missing messages field", () => {
    expect(parse([]).success).toBe(false);
    expect(assistantRequestSchema.safeParse({}).success).toBe(false);
  });

  it("rejects bad roles", () => {
    expect(parse([{ role: "system", text: "x" }]).success).toBe(false);
    expect(parse([{ role: "assistant", text: "x" }]).success).toBe(false);
  });

  it("rejects when the last message is from the model", () => {
    expect(parse([user("hi"), { role: "model", text: "hello" }]).success).toBe(false);
  });

  it("accepts a user/model/user conversation", () => {
    expect(parse([user("hi"), { role: "model", text: "hey" }, user("shoes")]).success).toBe(true);
  });

  it("keeps only the last 20 messages", () => {
    const msgs = Array.from({ length: 30 }, (_, i) =>
      i % 2 === 0 ? user(`m${i}`) : { role: "model", text: `m${i}` },
    );
    msgs.push(user("last"));
    const r = parse(msgs);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.messages).toHaveLength(20);
      expect(r.data.messages[19].text).toBe("last");
      expect(r.data.messages[0].text).toBe("m11");
    }
  });
});
