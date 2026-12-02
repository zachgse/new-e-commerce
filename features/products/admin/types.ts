import type { CategoryStatus, ProductStatus } from "@/lib/domain/constants";

/** Stock at or below this (but above 0) is flagged "Low stock" in the admin UI. */
export const LOW_STOCK_THRESHOLD = 5;

/** Admin-facing product (all statuses). Dates are ISO strings (client-safe). */
export type AdminProduct = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  categoryId: string;
  /** Category name (joined). */
  category: string;
  categoryStatus: CategoryStatus;
  image: string | null;
  /** Decimal string with 2 places, e.g. "199.00". */
  amount: string;
  /** Integer cents (D7). */
  priceCents: number;
  stock: number;
  status: ProductStatus;
  createdAt: string;
  updatedAt: string;
};

export type AdminProductPage = {
  items: AdminProduct[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};
