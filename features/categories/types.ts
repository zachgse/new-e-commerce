import type { CategoryStatus } from "@/lib/domain/constants";

/** Admin-facing category (all statuses). Dates are ISO strings (client-safe). */
export type AdminCategory = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: CategoryStatus;
  /** Products in this category that are not archived (the ones that block archiving). */
  productCount: number;
  createdAt: string;
  updatedAt: string;
};

/** Minimal category shape for product forms and filters. */
export type CategoryOption = {
  id: string;
  name: string;
  status: CategoryStatus;
};
