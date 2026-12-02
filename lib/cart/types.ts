import { z } from "zod";

/**
 * Cart items are DISPLAY ONLY. The server never trusts these prices,
 * quantities, or stock limits: it re-reads trusted product data and
 * recalculates every total at checkout (ORD-13).
 */
export const cartItemSchema = z.object({
  productId: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  image: z.string().nullable(),
  unitPriceCents: z.number().int().nonnegative(),
  quantity: z.number().int().positive(),
  maxQuantity: z.number().int().nonnegative().optional(),
  /** Ticked for checkout. Missing means selected (older persisted carts). */
  selected: z.boolean().optional(),
});

export type CartItem = z.infer<typeof cartItemSchema>;

/** Item as passed to `add`; quantity is a separate argument. */
export type CartItemInput = Omit<CartItem, "quantity">;

export const cartSchema = z.array(cartItemSchema);

export type AddResult = {
  /** Quantity of this product in the cart after the call. */
  quantity: number;
  /** True when the request was reduced to fit maxQuantity. */
  clamped: boolean;
};
