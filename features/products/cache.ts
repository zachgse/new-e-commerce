// Cache tag constants for storefront product reads. Admin product writes
// should call revalidateTag/updateTag with these (productsTag at minimum).

/** Every cached product read (lists, categories, trending, related). */
export const productsTag = "products";

/** A single product detail read, keyed by slug. */
export const productTag = (slug: string) => `product:${slug}`;

/** Category aggregate reads. */
export const categoriesTag = "product-categories";
