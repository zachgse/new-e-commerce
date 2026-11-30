"use client";

import { useId, useState } from "react";
import Form from "next/form";
import Link from "next/link";
import { Filter, RotateCcw, Search } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import type { CatalogCategory } from "@/features/products/types";
import {
  catalogQueryToSearch,
  type CatalogQuery,
} from "@/features/products/schemas/catalog-query";

const control =
  "h-10 w-full rounded-md border border-line bg-white px-3 text-sm text-black placeholder:text-ink-muted focus-visible:border-brand";

const pesos = (c?: number) =>
  c === undefined ? "" : c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2);

/** Filter state lives in the URL: submitting a GET form navigates with params. */
function FilterForm({
  query,
  categories,
  onDone,
}: {
  query: CatalogQuery;
  categories: CatalogCategory[];
  onDone?: () => void;
}) {
  const id = useId();
  return (
    <Form
      action="/products"
      onSubmit={onDone}
      className="flex flex-col gap-4"
      aria-label="Filter products"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-q`} className="text-sm font-medium">
          Search
        </label>
        <div className="relative">
          <input
            id={`${id}-q`}
            name="q"
            type="search"
            maxLength={100}
            defaultValue={query.q ?? ""}
            placeholder="Search by name"
            className={`${control} pr-9`}
          />
          <Search
            aria-hidden
            className="pointer-events-none absolute top-3 right-3 size-4 text-ink-muted"
          />
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-category`} className="text-sm font-medium">
          Category
        </label>
        <select
          id={`${id}-category`}
          name="category"
          defaultValue={query.category ?? ""}
          className={control}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name} ({c.count})
            </option>
          ))}
        </select>
      </div>

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">Price range (PHP)</legend>
        <div className="flex items-center gap-2">
          <input
            name="minPrice"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            aria-label="Minimum price"
            placeholder="Min"
            defaultValue={pesos(query.minPriceCents)}
            className={control}
          />
          <span aria-hidden className="text-ink-muted">
            -
          </span>
          <input
            name="maxPrice"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            aria-label="Maximum price"
            placeholder="Max"
            defaultValue={pesos(query.maxPriceCents)}
            className={control}
          />
        </div>
      </fieldset>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-availability`} className="text-sm font-medium">
          Availability
        </label>
        <select
          id={`${id}-availability`}
          name="availability"
          defaultValue={query.availability}
          className={control}
        >
          <option value="all">All products</option>
          <option value="in_stock">In stock only</option>
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-sort`} className="text-sm font-medium">
          Sort by
        </label>
        <select id={`${id}-sort`} name="sort" defaultValue={query.sort} className={control}>
          <option value="newest">Newest</option>
          <option value="price_asc">Price: low to high</option>
          <option value="price_desc">Price: high to low</option>
          <option value="name_asc">Name: A to Z</option>
        </select>
      </div>

      <div className="flex gap-2">
        <Button type="submit" className="flex-1" icon={<Filter aria-hidden className="size-4" />}>
          Apply
        </Button>
        <Link href="/products" onClick={onDone} className={buttonClasses({ variant: "outline" })}>
          <RotateCcw aria-hidden className="size-4" />
          Clear
        </Link>
      </div>
    </Form>
  );
}

/** Desktop: sidebar. Mobile: button that opens a filter drawer. */
export function ProductFilters({
  query,
  categories,
}: {
  query: CatalogQuery;
  categories: CatalogCategory[];
}) {
  const [open, setOpen] = useState(false);
  // Remount the form when the URL-derived query changes so defaults stay in sync.
  const formKey = catalogQueryToSearch(query);

  return (
    <>
      <div className="lg:hidden">
        <Button
          variant="outline"
          onClick={() => setOpen(true)}
          icon={<Filter aria-hidden className="size-4" />}
          aria-haspopup="dialog"
        >
          Filters
        </Button>
        <Drawer open={open} onClose={() => setOpen(false)} title="Filters" side="left">
          <div className="p-5">
            <FilterForm
              key={formKey}
              query={query}
              categories={categories}
              onDone={() => setOpen(false)}
            />
          </div>
        </Drawer>
      </div>
      <aside aria-label="Product filters" className="hidden lg:block">
        <h2 className="mb-4 text-lg font-semibold">Filters</h2>
        <FilterForm key={formKey} query={query} categories={categories} />
      </aside>
    </>
  );
}
