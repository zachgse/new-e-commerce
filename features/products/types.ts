/** UI-safe product shape. Raw DB rows never reach client components. */
export type CatalogProduct = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: string;
  image: string | null;
  /** Integer cents (decisions.md D7). */
  priceCents: number;
  stock: number;
  inStock: boolean;
};

export type CatalogCategory = {
  name: string;
  count: number;
  /** Image of a representative (newest in-stock-first) active product. */
  image: string | null;
};

export type CatalogPage = {
  items: CatalogProduct[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};
