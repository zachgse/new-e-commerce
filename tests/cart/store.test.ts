// Cart store (display only, ORD-13). No jsdom installed: a minimal window/localStorage stub.
import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "pasabuy:cart:v1";

function installWindow() {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  vi.stubGlobal("window", { localStorage, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  return data;
}

// The store keeps module-level state, so load a fresh copy per test.
async function freshStore() {
  vi.resetModules();
  return import("@/lib/cart/store");
}

const item = (id: string, over = {}) => ({
  productId: id,
  slug: `slug-${id}`,
  name: `Item ${id}`,
  image: null,
  unitPriceCents: 1000,
  maxQuantity: 10,
  ...over,
});

let data: Map<string, string>;
beforeEach(() => {
  data = installWindow();
});

describe("refreshLines", () => {
  it("updates price and maxQuantity but keeps quantities", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 3);
    s.addItem(item("b"), 2);
    s.refreshLines([
      { productId: "a", unitPriceCents: 1250, maxQuantity: 2 }, // stock dropped below quantity
      { productId: "b", unitPriceCents: 1000, maxQuantity: 10 }, // unchanged
    ]);
    const lines = s.getSnapshot();
    expect(lines.find((l) => l.productId === "a")).toMatchObject({
      unitPriceCents: 1250,
      maxQuantity: 2,
      quantity: 3, // not silently reduced; checkout flags it
    });
    expect(lines.find((l) => l.productId === "b")).toMatchObject({ quantity: 2, unitPriceCents: 1000 });
    expect(JSON.parse(data.get(KEY)!)).toHaveLength(2);
  });

  it("is a no-op (same snapshot reference, no listener call) when nothing changed", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    const before = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.refreshLines([{ productId: "a", unitPriceCents: 1000, maxQuantity: 10 }]);
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("ignores unknown products and never adds lines", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.refreshLines([{ productId: "zzz", unitPriceCents: 5, maxQuantity: 1 }]);
    expect(s.getSnapshot()).toHaveLength(1);
  });

  it("notifies subscribers when something changed", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    const listener = vi.fn();
    s.subscribe(listener);
    s.refreshLines([{ productId: "a", unitPriceCents: 1, maxQuantity: 10 }]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("cart basics", () => {
  it("clamps quantity to maxQuantity and reports it", async () => {
    const s = await freshStore();
    expect(s.addItem(item("a", { maxQuantity: 2 }), 5)).toEqual({ quantity: 2, clamped: true });
  });

  it("does not add an out-of-stock item", async () => {
    const s = await freshStore();
    expect(s.addItem(item("a", { maxQuantity: 0 }), 1)).toEqual({ quantity: 0, clamped: true });
    expect(s.getSnapshot()).toHaveLength(0);
  });

  it("setQuantity below 1 removes the line; subtotal is integer cents", async () => {
    const s = await freshStore();
    s.addItem(item("a", { unitPriceCents: 1999 }), 3);
    expect(s.subtotalCents(s.getSnapshot())).toBe(5997);
    expect(s.countItems(s.getSnapshot())).toBe(3);
    s.setQuantity("a", 0);
    expect(s.getSnapshot()).toHaveLength(0);
    expect(data.has(KEY)).toBe(false);
  });

  it("corrupt storage is treated as an empty cart", async () => {
    data.set(KEY, "{not json");
    const s = await freshStore();
    expect(s.getSnapshot()).toHaveLength(0);
    data.set(KEY, JSON.stringify([{ productId: "a", quantity: -4 }]));
    expect(s.getSnapshot()).toHaveLength(0);
  });
});
