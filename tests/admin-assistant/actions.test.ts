// confirmProposalAction / cancelProposalAction (D14, AUTH-05, AI-08, AI-10): requireAdmin first,
// zod-validated input, safe error results, cache invalidation on applied rows.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/lib/db/testing";
import { categories, products } from "@/lib/db/schema";
import { runProposalTool } from "@/features/admin-assistant/proposal-tools";
import { categoriesTag, productTag, productsTag } from "@/features/products/cache";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import type { AppUser } from "@/lib/auth/session";
import { insertCategory, insertProduct, truncateAll, type TestDb } from "../helpers/db";
import { asDb, getOrder } from "../helpers/orders";
import { allProposals, bareOrder, mkAdmin, proposalById } from "../helpers/assistant";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  requireAdmin: vi.fn(),
  updateTag: vi.fn(),
  revalidatePath: vi.fn(),
  providerCall: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath, updateTag: h.updateTag, revalidateTag: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireAdmin: h.requireAdmin }));
// Maya has no API to cancel a checkout: no provider call may happen on cancel.
vi.mock("@/features/payments", () => ({
  getPaymentProvider: () => ({
    createCheckoutSession: h.providerCall,
    getPaymentState: h.providerCall,
    getPaymentReference: h.providerCall,
    getCheckout: h.providerCall,
  }),
}));

import { cancelProposalAction, confirmProposalAction } from "@/features/admin-assistant/actions";

let db: TestDb;
let close: () => Promise<void>;
let admin: AppUser;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  h.db = db;
});
afterAll(async () => {
  await close();
});

let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await truncateAll(db);
  admin = await mkAdmin(db);
  for (const m of [h.requireAdmin, h.updateTag, h.revalidatePath, h.providerCall]) m.mockReset();
  h.requireAdmin.mockImplementation(async () => admin);
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

async function propose(name: string, args: unknown): Promise<string> {
  const out = await runProposalTool(name, args, { admin, db: asDb(db), requestText: "x" });
  if (!out.proposal) throw new Error(JSON.stringify(out.model));
  return out.proposal.id;
}

describe("authentication and authorization (AUTH-05)", () => {
  it("both actions call requireAdmin before doing anything", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    await confirmProposalAction({ id });
    await cancelProposalAction({ id });
    expect(h.requireAdmin).toHaveBeenCalledTimes(2);
  });

  it("unauthenticated: error result, nothing applied, proposal untouched", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    h.requireAdmin.mockRejectedValue(new UnauthorizedError());
    for (const r of [await confirmProposalAction({ id }), await cancelProposalAction({ id })]) {
      expect(r).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    }
    expect(await db.select().from(categories)).toHaveLength(0);
    expect((await proposalById(db, id)).status).toBe("proposed");
  });

  it("a customer (non-admin): error result, nothing applied, proposal untouched", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    h.requireAdmin.mockRejectedValue(new ForbiddenError());
    for (const r of [await confirmProposalAction({ id }), await cancelProposalAction({ id })]) {
      expect(r).toMatchObject({ ok: false, code: "FORBIDDEN" });
    }
    expect(await db.select().from(categories)).toHaveLength(0);
    expect((await proposalById(db, id)).status).toBe("proposed");
  });

  it("an unexpected requireAdmin failure becomes a generic error with no detail", async () => {
    h.requireAdmin.mockRejectedValue(new Error("db password leaked"));
    const r = await confirmProposalAction({ id: "x" });
    expect(r).toMatchObject({ ok: false, code: "INTERNAL" });
    expect(JSON.stringify(r)).not.toContain("leaked");
  });

  it("someone else's proposal is NOT_FOUND through the action too", async () => {
    const other = await mkAdmin(db);
    const out = await runProposalTool("propose_create_category", { name: "Candy" }, { admin: other, db: asDb(db), requestText: "" });
    const id = out.proposal!.id;
    expect(await confirmProposalAction({ id })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await cancelProposalAction({ id })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect((await proposalById(db, id)).status).toBe("proposed");
  });
});

describe("input validation", () => {
  const bad: [string, unknown][] = [
    ["no input", undefined],
    ["null", null],
    ["a string", "abc"],
    ["missing id", {}],
    ["numeric id", { id: 5 }],
    ["id over 60 chars", { id: "a".repeat(61) }],
    ["excludedRowIds not an array", { id: "x", excludedRowIds: "r1" }],
    ["excludedRowIds with a non-string", { id: "x", excludedRowIds: [1] }],
    ["too many excludedRowIds", { id: "x", excludedRowIds: Array.from({ length: 51 }, (_, i) => `r${i}`) }],
    ["an over-long row id", { id: "x", excludedRowIds: ["r".repeat(41)] }],
  ];
  it.each(bad)("confirm rejects %s with a validation error", async (_l, input) => {
    const r = await confirmProposalAction(input);
    expect(r).toMatchObject({ ok: false, code: "VALIDATION" });
  });

  it.each(bad.filter(([l]) => !/excluded|row id/.test(l)))("cancel rejects %s with a validation error", async (_l, input) => {
    expect(await cancelProposalAction(input)).toMatchObject({ ok: false, code: "VALIDATION" });
  });

  it("a malformed id that passes zod is NOT_FOUND, not a crash", async () => {
    expect(await confirmProposalAction({ id: "not-a-uuid" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await cancelProposalAction({ id: "not-a-uuid" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("excluded ids not in the proposal: VALIDATION and nothing claimed", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    expect(await confirmProposalAction({ id, excludedRowIds: ["r9"] })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect((await proposalById(db, id)).status).toBe("proposed");
    expect(await db.select().from(categories)).toHaveLength(0);
  });
});

describe("results and cache invalidation", () => {
  it("confirm returns ok with the per-row results, and a repeat is a CONFLICT result", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    const r = await confirmProposalAction({ id });
    expect(r).toMatchObject({ ok: true, data: { id, status: "completed", results: [{ rowId: "r1", outcome: "applied" }] } });
    expect(await confirmProposalAction({ id })).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await db.select().from(categories)).toHaveLength(1);
  });

  it("cancel returns ok, then a confirm is a CONFLICT result", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    expect(await cancelProposalAction({ id })).toEqual({ ok: true, data: { id, status: "cancelled" } });
    expect(await confirmProposalAction({ id })).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await db.select().from(categories)).toHaveLength(0);
  });

  it("product writes expire the product, category and per-slug cache tags", async () => {
    const c = await insertCategory(db, { name: "Snacks", slug: "snacks" });
    await insertProduct(db, { slug: "chips", categoryId: c.id });
    const id = await propose("propose_set_product_status", { products: ["chips"], status: "inactive" });
    await confirmProposalAction({ id });
    const tags = h.updateTag.mock.calls.map((x) => x[0]);
    expect(tags).toEqual(expect.arrayContaining([productsTag, categoriesTag, productTag("chips")]));
    expect((await db.select().from(products).where(eq(products.slug, "chips")))[0].status).toBe("inactive");
  });

  it("category writes expire the catalog tags", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    await confirmProposalAction({ id });
    expect(h.updateTag.mock.calls.map((x) => x[0])).toEqual(expect.arrayContaining([productsTag, categoriesTag]));
  });

  it("order writes revalidate the order pages", async () => {
    const o = await bareOrder(db);
    const id = await propose("propose_set_order_status", { orders: [o.orderNumber], status: "processing" });
    await confirmProposalAction({ id });
    const paths = h.revalidatePath.mock.calls.map((x) => x[0]);
    expect(paths).toEqual(expect.arrayContaining(["/admin/orders", `/orders/${o.id}`]));
  });

  it("cancelling an unpaid Maya order through the assistant cancels it and makes no provider call (Maya cannot cancel a checkout)", async () => {
    const o = await bareOrder(db, { paymentMethod: "maya", mayaCheckoutId: "co_test_1", mayaCheckoutUrl: "https://pay.example/1" });
    const id = await propose("propose_cancel_orders", { orders: [o.orderNumber] });
    const r = await confirmProposalAction({ id });
    expect(r).toMatchObject({ ok: true });
    expect((await getOrder(db, o.id)).status).toBe("cancelled");
    expect(h.providerCall).not.toHaveBeenCalled();
    expect(h.revalidatePath.mock.calls.map((x) => x[0])).toEqual(expect.arrayContaining(["/admin/orders", `/orders/${o.id}`]));
  });

  it("a failing cache call does not turn an applied cancel into a failure", async () => {
    const o = await bareOrder(db, { paymentMethod: "maya", mayaCheckoutId: "co_test_2", mayaCheckoutUrl: "https://pay.example/2" });
    h.revalidatePath.mockImplementation(() => {
      throw new Error("cache down");
    });
    const id = await propose("propose_cancel_orders", { orders: [o.orderNumber] });
    const r = await confirmProposalAction({ id });
    expect(r).toMatchObject({ ok: true, data: { results: [{ outcome: "applied" }] } });
    expect((await getOrder(db, o.id)).status).toBe("cancelled");
    expect((await proposalById(db, id)).status).toBe("completed");
  });

  it("no proposal is created or changed by the actions beyond the status transition", async () => {
    const id = await propose("propose_create_category", { name: "Candy" });
    await confirmProposalAction({ id });
    expect(await allProposals(db)).toHaveLength(1);
  });
});
