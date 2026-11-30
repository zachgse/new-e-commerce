import Link from "next/link";
import { RotateCcw, Search } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { PRODUCT_STATUSES } from "@/lib/domain/constants";
import {
  ADMIN_PRODUCT_SORTS,
  ADMIN_SORT_LABELS,
  type AdminProductQuery,
} from "@/features/products/admin/query";

/**
 * Plain GET form: filters live in the URL and work without client JS.
 * Submitting resets to page 1 (page is not a form field).
 */
export function AdminProductFilters({
  query,
  categories,
}: {
  query: AdminProductQuery;
  categories: string[];
}) {
  const hasFilters = Boolean(query.q || query.category || query.status || query.sort !== "updated");
  return (
    <form
      method="get"
      action="/admin/products"
      role="search"
      aria-label="Filter products"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end"
    >
      <Input
        name="q"
        type="search"
        label="Search"
        placeholder="Name or slug"
        defaultValue={query.q ?? ""}
        maxLength={100}
      />
      <Select name="category" label="Category" defaultValue={query.category ?? ""}>
        <option value="">All categories</option>
        {query.category && !categories.includes(query.category) ? (
          <option value={query.category}>{query.category}</option>
        ) : null}
        {categories.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
      <Select name="status" label="Status" defaultValue={query.status ?? ""}>
        <option value="">All statuses</option>
        {PRODUCT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {s[0].toUpperCase() + s.slice(1)}
          </option>
        ))}
      </Select>
      <Select name="sort" label="Sort by" defaultValue={query.sort}>
        {ADMIN_PRODUCT_SORTS.map((s) => (
          <option key={s} value={s}>
            {ADMIN_SORT_LABELS[s]}
          </option>
        ))}
      </Select>
      <div className="flex gap-2">
        <Button type="submit" icon={<Search aria-hidden className="size-4" />}>
          Apply
        </Button>
        {hasFilters ? (
          <Link href="/admin/products" className={buttonClasses({ variant: "outline" })}>
            <RotateCcw aria-hidden className="size-4" />
            Clear
          </Link>
        ) : null}
      </div>
    </form>
  );
}
