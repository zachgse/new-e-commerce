// Cache tag constants for storefront product and category reads. Admin product
// and category writes call updateTag with these (productsTag + categoriesTag).

/** Every cached product read (lists, categories, trending, related). */
export const productsTag = "products";

/** A single product detail read, keyed by slug. */
export const productTag = (slug: string) => `product:${slug}`;

/** Category aggregate reads; also expired by admin category writes. */
export const categoriesTag = "product-categories";
