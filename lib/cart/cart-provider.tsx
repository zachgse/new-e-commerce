"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  addItem,
  clearCart,
  countItems,
  getServerSnapshot,
  getSnapshot,
  refreshLines,
  removeItem,
  removeItems,
  selectedItems as pickSelected,
  setAllSelected,
  setQuantity,
  setSelected,
  subtotalCents,
  subscribe,
  type LineRefresh,
} from "./store";
import type { AddResult, CartItem, CartItemInput } from "./types";

export type CartContextValue = {
  items: readonly CartItem[];
  /** Total units across all lines. */
  count: number;
  /** Integer cents, display only (the server recalculates; ORD-13). */
  subtotalCents: number;
  /** Lines ticked for checkout (a missing flag counts as ticked). */
  selectedItems: readonly CartItem[];
  /** Total units across the ticked lines. */
  selectedCount: number;
  /** Integer cents for the ticked lines, display only. */
  selectedSubtotalCents: number;
  /** Every line is ticked (false for an empty cart). */
  allSelected: boolean;
  /** At least one line is ticked. */
  someSelected: boolean;
  toggleSelected: (productId: string, selected: boolean) => void;
  selectAll: (selected: boolean) => void;
  /** Remove several lines (e.g. the ones that were just ordered). */
  removeMany: (productIds: readonly string[]) => void;
  add: (item: CartItemInput, quantity?: number) => AddResult;
  setQuantity: (productId: string, quantity: number) => void;
  remove: (productId: string) => void;
  /** Apply live price/stock from a server quote (display only). */
  refresh: (updates: readonly LineRefresh[]) => void;
  clear: () => void;
  isOpen: boolean;
  open: () => void;
  close: () => void;
};

type DrawerState = Pick<CartContextValue, "isOpen" | "open" | "close">;

const CartContext = createContext<DrawerState | null>(null);

/**
 * Holds only the drawer state. Cart items are NOT read here: the provider sits
 * above Suspense boundaries, so it finishes hydrating (and switches to the
 * localStorage snapshot) before suspended children hydrate. Passing items via
 * context would hand those children the client value during their hydration
 * and cause a mismatch. Each `useCart()` caller subscribes to the store itself,
 * so every component hydrates with `getServerSnapshot()`.
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const open = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({ isOpen, open, close }), [isOpen, open, close]);
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside <CartProvider>");
  const items = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  return useMemo<CartContextValue>(() => {
    const selected = pickSelected(items);
    return {
      items,
      count: countItems(items),
      subtotalCents: subtotalCents(items),
      selectedItems: selected,
      selectedCount: countItems(selected),
      selectedSubtotalCents: subtotalCents(selected),
      allSelected: items.length > 0 && selected.length === items.length,
      someSelected: selected.length > 0,
      toggleSelected: setSelected,
      selectAll: setAllSelected,
      removeMany: removeItems,
      add: addItem,
      setQuantity,
      remove: removeItem,
      refresh: refreshLines,
      clear: clearCart,
      ...ctx,
    };
  }, [items, ctx]);
}
