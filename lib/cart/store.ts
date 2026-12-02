import {
  cartSchema,
  type AddResult,
  type CartItem,
  type CartItemInput,
} from "./types";

/**
 * Client-side cart store backed by localStorage, shaped for
 * useSyncExternalStore (SSR-safe; synced across tabs via `storage` events).
 *
 * Prices here are DISPLAY ONLY. The server recalculates everything (ORD-13).
 */

const STORAGE_KEY = "pasabuy:cart:v1";
const EMPTY: readonly CartItem[] = Object.freeze([]);

type Snapshot = { raw: string | null; items: readonly CartItem[] };

let snapshot: Snapshot = { raw: null, items: EMPTY };
// Set when localStorage is unavailable; the in-memory snapshot is then authoritative.
let memoryOnly = false;
const listeners = new Set<() => void>();
let storageListening = false;

function parse(raw: string | null): readonly CartItem[] {
  if (!raw) return EMPTY;
  try {
    const result = cartSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : EMPTY;
  } catch {
    return EMPTY;
  }
}

/** Stable snapshot: same reference until the stored value changes. */
export function getSnapshot(): readonly CartItem[] {
  if (memoryOnly) return snapshot.items;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    memoryOnly = true;
    return snapshot.items;
  }
  if (raw !== snapshot.raw) snapshot = { raw, items: parse(raw) };
  return snapshot.items;
}

export function getServerSnapshot(): readonly CartItem[] {
  return EMPTY;
}

function emit() {
  listeners.forEach((l) => l());
}

function onStorage(event: StorageEvent) {
  if (event.key === STORAGE_KEY || event.key === null) emit();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageListening) {
    window.addEventListener("storage", onStorage);
    storageListening = true;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && storageListening) {
      window.removeEventListener("storage", onStorage);
      storageListening = false;
    }
  };
}

function write(items: readonly CartItem[]) {
  const raw = items.length ? JSON.stringify(items) : null;
  if (!memoryOnly) {
    try {
      if (raw === null) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, raw);
    } catch {
      memoryOnly = true;
    }
  }
  snapshot = { raw, items: items.length ? items : EMPTY };
  emit();
}

function clampQty(quantity: number, max: number | undefined): number {
  const q = Math.max(0, Math.floor(quantity));
  return max === undefined ? q : Math.min(q, max);
}

/** Adds (or merges into) a line, clamped to maxQuantity. Adding or re-adding a product always ticks its line. */
export function addItem(item: CartItemInput, quantity = 1): AddResult {
  const current = getSnapshot();
  const existing = current.find((i) => i.productId === item.productId);
  const requested = (existing?.quantity ?? 0) + Math.max(1, Math.floor(quantity));
  const final = clampQty(requested, item.maxQuantity);
  if (final <= 0) {
    // Nothing can be added (no stock); drop any stale line.
    if (existing) write(current.filter((i) => i.productId !== item.productId));
    return { quantity: 0, clamped: true };
  }
  const next: CartItem = { ...item, quantity: final, selected: true };
  write(
    existing
      ? current.map((i) => (i.productId === item.productId ? next : i))
      : [...current, next],
  );
  return { quantity: final, clamped: final < requested };
}

/** Sets an exact quantity (clamped). Quantity < 1 removes the line. */
export function setQuantity(productId: string, quantity: number): void {
  const current = getSnapshot();
  const existing = current.find((i) => i.productId === productId);
  if (!existing) return;
  const final = clampQty(quantity, existing.maxQuantity);
  if (final < 1) return removeItem(productId);
  if (final === existing.quantity) return;
  write(current.map((i) => (i.productId === productId ? { ...i, quantity: final } : i)));
}

export function removeItem(productId: string): void {
  const current = getSnapshot();
  if (!current.some((i) => i.productId === productId)) return;
  write(current.filter((i) => i.productId !== productId));
}

/** Removes several lines at once; no write when none match. */
export function removeItems(productIds: readonly string[]): void {
  if (productIds.length === 0) return;
  const ids = new Set(productIds);
  const current = getSnapshot();
  if (!current.some((i) => ids.has(i.productId))) return;
  write(current.filter((i) => !ids.has(i.productId)));
}

/** Removes every ticked line. */
export function removeSelected(): void {
  const current = getSnapshot();
  if (!current.some(isSelected)) return;
  write(current.filter((i) => !isSelected(i)));
}

export function setSelected(productId: string, selected: boolean): void {
  const current = getSnapshot();
  const existing = current.find((i) => i.productId === productId);
  if (!existing || isSelected(existing) === selected) return;
  write(current.map((i) => (i.productId === productId ? { ...i, selected } : i)));
}

export function setAllSelected(selected: boolean): void {
  const current = getSnapshot();
  if (current.every((i) => isSelected(i) === selected)) return;
  write(current.map((i) => (isSelected(i) === selected ? i : { ...i, selected })));
}

export type LineRefresh = { productId: string; unitPriceCents: number; maxQuantity: number };

/**
 * Updates display price and stock cap from a server quote. Quantities are left
 * alone (the checkout flags lines that no longer fit); totals stay server-side.
 */
export function refreshLines(updates: readonly LineRefresh[]): void {
  const current = getSnapshot();
  let changed = false;
  const next = current.map((item) => {
    const u = updates.find((x) => x.productId === item.productId);
    if (!u || (u.unitPriceCents === item.unitPriceCents && u.maxQuantity === item.maxQuantity)) {
      return item;
    }
    changed = true;
    return { ...item, unitPriceCents: u.unitPriceCents, maxQuantity: u.maxQuantity };
  });
  if (changed) write(next);
}

export function clearCart(): void {
  if (getSnapshot().length === 0) return;
  write(EMPTY);
}

/** A missing flag means selected, so older persisted carts are all ticked. */
export function isSelected(item: CartItem): boolean {
  return item.selected !== false;
}

export function selectedItems(items: readonly CartItem[]): CartItem[] {
  return items.filter(isSelected);
}

export function countItems(items: readonly CartItem[]): number {
  return items.reduce((sum, i) => sum + i.quantity, 0);
}

/** Integer cents. Display only. */
export function subtotalCents(items: readonly CartItem[]): number {
  return items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0);
}
