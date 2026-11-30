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
  setQuantity,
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

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const items = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [isOpen, setOpen] = useState(false);
  const open = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);

  const value = useMemo<CartContextValue>(
    () => ({
      items,
      count: countItems(items),
      subtotalCents: subtotalCents(items),
      add: addItem,
      setQuantity,
      remove: removeItem,
      refresh: refreshLines,
      clear: clearCart,
      isOpen,
      open,
      close,
    }),
    [items, isOpen, open, close],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside <CartProvider>");
  return ctx;
}
