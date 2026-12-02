// Catalog query parsing: the retired `availability` param is ignored (D12, PROD-09).
import { describe, expect, it } from "vitest";
import { catalogQueryToSearch, parseCatalogQuery } from "@/features/products/schemas/catalog-query";

describe("availability param retired (D12)", () => {
  it("parseCatalogQuery accepts availability=in_stock and ignores it", () => {
    const q = parseCatalogQuery({ availability: "in_stock" });
    expect(q).not.toHaveProperty("availability");
    expect(q.sort).toBe("newest");
    expect(q.page).toBe(1);
  });

  it("ignores availability alongside other params, array or garbage values", () => {
    for (const availability of ["in_stock", "out_of_stock", ["in_stock", "x"], "???"]) {
      const q = parseCatalogQuery({ availability, q: "shoe", category: "shoes" });
      expect(q).not.toHaveProperty("availability");
      expect(q.q).toBe("shoe");
      expect(q.category).toBe("shoes");
    }
  });

  it("catalogQueryToSearch never emits availability", () => {
    const q = parseCatalogQuery({ availability: "in_stock", q: "a", sort: "price_asc", page: "2" });
    expect(catalogQueryToSearch(q)).not.toContain("availability");
    expect(catalogQueryToSearch({ ...q, availability: "in_stock" } as never)).not.toContain("availability");
    expect(catalogQueryToSearch(parseCatalogQuery({ availability: "in_stock" }))).toBe("");
  });
});
