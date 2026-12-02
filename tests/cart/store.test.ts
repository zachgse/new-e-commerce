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

const ids = (items: readonly { productId: string }[]) => items.map((i) => i.productId);

describe("line selection (default selected)", () => {
  it("addItem marks a new line selected: true", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    expect(s.getSnapshot()[0].selected).toBe(true);
    expect(JSON.parse(data.get(KEY)!)[0].selected).toBe(true);
  });

  it("legacy stored lines without the flag count as selected", async () => {
    data.set(KEY, JSON.stringify([item("a", { quantity: 1 }), item("b", { quantity: 2 })]));
    const s = await freshStore();
    const lines = s.getSnapshot();
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => s.isSelected(l))).toBe(true);
    expect(ids(s.selectedItems(lines))).toEqual(["a", "b"]);
  });

  it("isSelected is false only for an explicit false", async () => {
    const s = await freshStore();
    const base = { ...item("a"), quantity: 1 };
    expect(s.isSelected(base)).toBe(true);
    expect(s.isSelected({ ...base, selected: true })).toBe(true);
    expect(s.isSelected({ ...base, selected: false })).toBe(false);
  });

  it("selectedItems returns only ticked lines, in order", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.addItem(item("c"), 1);
    s.setSelected("b", false);
    expect(ids(s.selectedItems(s.getSnapshot()))).toEqual(["a", "c"]);
  });

  it("setSelected unticks and reticks one line and persists it", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.setSelected("a", false);
    expect(s.isSelected(s.getSnapshot()[0])).toBe(false);
    expect(s.isSelected(s.getSnapshot()[1])).toBe(true);
    expect(JSON.parse(data.get(KEY)!)[0].selected).toBe(false);
    s.setSelected("a", true);
    expect(s.isSelected(s.getSnapshot()[0])).toBe(true);
  });

  it("setSelected is a no-op for unchanged value or unknown product", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    const before = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.setSelected("a", true);
    s.setSelected("zzz", false);
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("setSelected(true) on a legacy line without the flag is a no-op", async () => {
    data.set(KEY, JSON.stringify([item("a", { quantity: 1 })]));
    const s = await freshStore();
    const before = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.setSelected("a", true);
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("setAllSelected changes every line and notifies once", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.setSelected("a", false);
    const listener = vi.fn();
    s.subscribe(listener);
    s.setAllSelected(false);
    expect(s.getSnapshot().every((l) => !s.isSelected(l))).toBe(true);
    s.setAllSelected(true);
    expect(s.getSnapshot().every((l) => s.isSelected(l))).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("setAllSelected is a no-op when all lines already match, and on an empty cart", async () => {
    const s = await freshStore();
    const emptyBefore = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.setAllSelected(true);
    s.setAllSelected(false);
    expect(s.getSnapshot()).toBe(emptyBefore);
    s.addItem(item("a"), 1);
    listener.mockClear();
    const before = s.getSnapshot();
    s.setAllSelected(true);
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("setAllSelected(false) updates ticked lines and leaves unticked ones unticked", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.setSelected("b", false);
    const [a] = s.getSnapshot();
    s.setAllSelected(false);
    expect(s.getSnapshot()[0]).not.toBe(a);
    expect(s.getSnapshot()[1].selected).toBe(false);
  });

  it("addItem re-selects a previously unticked line and merges quantity", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.setSelected("a", false);
    s.addItem(item("a"), 2);
    const line = s.getSnapshot()[0];
    expect(line.quantity).toBe(3);
    expect(line.selected).toBe(true);
  });

  it("setQuantity and refreshLines keep an unticked line unticked", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.setSelected("a", false);
    s.setQuantity("a", 4);
    s.refreshLines([{ productId: "a", unitPriceCents: 1, maxQuantity: 10 }]);
    expect(s.getSnapshot()[0]).toMatchObject({ quantity: 4, unitPriceCents: 1, selected: false });
  });
});

describe("removeItems / removeSelected", () => {
  it("removeItems removes only the listed lines", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.addItem(item("c"), 1);
    s.removeItems(["a", "c", "unknown"]);
    expect(ids(s.getSnapshot())).toEqual(["b"]);
  });

  it("removeItems leaves unselected lines in place and clears storage when emptied", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.setSelected("b", false);
    s.removeItems(["a"]);
    expect(ids(s.getSnapshot())).toEqual(["b"]);
    expect(s.isSelected(s.getSnapshot()[0])).toBe(false);
    s.removeItems(["b"]);
    expect(s.getSnapshot()).toHaveLength(0);
    expect(data.has(KEY)).toBe(false);
  });

  it("removeItems is a no-op for an empty list or no matches", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    const before = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.removeItems([]);
    s.removeItems(["zzz"]);
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("removeSelected removes ticked lines and keeps unticked ones", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.addItem(item("b"), 1);
    s.addItem(item("c"), 1);
    s.setSelected("b", false);
    s.removeSelected();
    expect(ids(s.getSnapshot())).toEqual(["b"]);
    expect(JSON.parse(data.get(KEY)!)).toHaveLength(1);
  });

  it("removeSelected empties the cart when everything is ticked (legacy lines too)", async () => {
    data.set(KEY, JSON.stringify([item("a", { quantity: 1 })]));
    const s = await freshStore();
    s.removeSelected();
    expect(s.getSnapshot()).toHaveLength(0);
    expect(data.has(KEY)).toBe(false);
  });

  it("removeSelected is a no-op when nothing is ticked", async () => {
    const s = await freshStore();
    s.addItem(item("a"), 1);
    s.setAllSelected(false);
    const before = s.getSnapshot();
    const listener = vi.fn();
    s.subscribe(listener);
    s.removeSelected();
    expect(s.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });
});
