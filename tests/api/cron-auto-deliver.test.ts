// GET /api/cron/auto-deliver (D17): bearer CRON_SECRET auth and result shape.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getEnv: vi.fn(), run: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/env", () => ({ getEnv: h.getEnv }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/features/orders/services/order-service", () => ({ autoCompleteShippedOrders: h.run }));

import { GET } from "@/app/api/cron/auto-deliver/route";

const SECRET = "a-long-enough-cron-secret";
const call = (auth?: string) =>
  GET(new Request("http://x/api/cron/auto-deliver", { headers: auth ? { authorization: auth } : {} }));

beforeEach(() => {
  h.getEnv.mockReset().mockReturnValue({ CRON_SECRET: SECRET });
  h.run.mockReset().mockResolvedValue({ delivered: 2, skipped: 1 });
  h.revalidate.mockReset();
});

describe("GET /api/cron/auto-deliver", () => {
  it("503 when CRON_SECRET is unset, even with a header", async () => {
    h.getEnv.mockReturnValue({});
    expect((await call("Bearer undefined")).status).toBe(503);
    expect(h.run).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "Bearer wrong", SECRET, `bearer ${SECRET}`, `Bearer ${SECRET}x`])(
    "401 for authorization=%j",
    async (auth) => {
      expect((await call(auth)).status).toBe(401);
      expect(h.run).not.toHaveBeenCalled();
    },
  );

  it("200 with { delivered, skipped } and no-store for the correct bearer", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ delivered: 2, skipped: 1 });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.revalidate).toHaveBeenCalled();
  });

  it("does not revalidate when nothing was delivered", async () => {
    h.run.mockResolvedValue({ delivered: 0, skipped: 0 });
    expect((await call(`Bearer ${SECRET}`)).status).toBe(200);
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("500 with a generic body when the job throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.run.mockRejectedValue(new Error("db down: secret detail"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret detail");
  });
});
