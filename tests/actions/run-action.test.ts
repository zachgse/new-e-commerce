import { afterEach, describe, expect, it, vi } from "vitest";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "@/lib/errors";
import { parseInput, runAction, zodFieldErrors } from "@/lib/actions/run-action";

afterEach(() => vi.restoreAllMocks());

describe("runAction (NFR-09, AUTH-03)", () => {
  it("wraps success", async () => {
    expect(await runAction(async () => 42)).toEqual({ ok: true, data: 42 });
  });

  it.each([
    [new UnauthorizedError(), "UNAUTHORIZED"],
    [new ForbiddenError(), "FORBIDDEN"],
    [new NotFoundError(), "NOT_FOUND"],
    [new ConflictError(), "CONFLICT"],
    [new AppError("CUSTOM", "custom msg"), "CUSTOM"],
  ])("maps %s to a safe error", async (err, code) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runAction(async () => {
      throw err;
    });
    expect(r).toEqual({ ok: false, error: err.message, code });
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps ValidationError with fieldErrors", async () => {
    const r = await runAction(async () => {
      throw new ValidationError(undefined, { email: "bad" });
    });
    expect(r).toEqual({
      ok: false,
      error: "Please check the highlighted fields.",
      fieldErrors: { email: "bad" },
      code: "VALIDATION",
    });
  });

  it("maps raw ZodError to fieldErrors", async () => {
    const r = await runAction(async () => z.object({ a: z.string() }).parse({}));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("VALIDATION");
      expect(Object.keys(r.fieldErrors ?? {})).toEqual(["a"]);
    }
  });

  it("hides unexpected error details and logs server-side", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = new Error('password=hunter2 relation "users" does not exist');
    const r = await runAction(async () => {
      throw boom;
    });
    expect(r).toEqual({
      ok: false,
      error: "Something went wrong. Please try again.",
      code: "INTERNAL",
    });
    const json = JSON.stringify(r);
    expect(json).not.toContain("hunter2");
    expect(json).not.toContain("users");
    expect(json).not.toContain("stack");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toContain(boom);
  });

  it("rethrows Next redirect errors", async () => {
    await expect(
      runAction(async () => {
        redirect("/login");
      }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
  });

  it("rethrows Next notFound errors without logging", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runAction(async () => {
        notFound();
      }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_") });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("parseInput / zodFieldErrors", () => {
  const schema = z.object({
    name: z.string().min(1, "Name required"),
    qty: z.number().int().positive(),
    nested: z.object({ x: z.string() }),
  });

  it("returns parsed data", () => {
    expect(parseInput(schema, { name: "a", qty: 1, nested: { x: "y" } }).qty).toBe(1);
  });

  it("throws ValidationError with dotted paths, first message per field", () => {
    try {
      parseInput(schema, { name: "", qty: 0, nested: {} });
      throw new Error("should throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      const fe = (e as ValidationError).fieldErrors;
      expect(fe.name).toBe("Name required");
      expect(fe).toHaveProperty("qty");
      expect(fe).toHaveProperty("nested.x");
    }
  });

  it("uses _ for root-level issues", () => {
    const r = z.string().safeParse(1);
    expect(r.success).toBe(false);
    if (!r.success) expect(Object.keys(zodFieldErrors(r.error))).toEqual(["_"]);
  });
});
