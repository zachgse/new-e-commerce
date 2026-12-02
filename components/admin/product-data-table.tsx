"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Plus, RotateCcw } from "lucide-react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnFiltersState,
  type FilterFn,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PRODUCT_STATUSES } from "@/lib/domain/constants";
import { cn } from "@/lib/utils/cn";
import { ADMIN_PRODUCT_PAGE_SIZE } from "@/features/products/admin/query";
import type { AdminProduct } from "@/features/products/admin/types";
import type { CategoryOption } from "@/features/categories/types";
import { ProductFormModal } from "./product-form-modal";
import { ariaSort, getProductColumns } from "./product-columns";

type ModalState = { kind: "new" } | { kind: "edit"; id: string } | null;

const nameOrSlug: FilterFn<AdminProduct> = (row, _id, value: string) => {
  const q = String(value ?? "").trim().toLowerCase();
  if (!q) return true;
  const p = row.original;
  return p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q);
};

/** Keep ?new / ?edit in the address bar without a navigation or server round trip. */
function syncModalUrl(modal: ModalState) {
  const url = new URL(window.location.href);
  url.searchParams.delete("new");
  url.searchParams.delete("edit");
  if (modal?.kind === "new") url.searchParams.set("new", "1");
  if (modal?.kind === "edit") url.searchParams.set("edit", modal.id);
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function ProductDataTable({
  products,
  categories,
}: {
  products: AdminProduct[];
  categories: CategoryOption[];
}) {
  const searchParams = useSearchParams();

  // Deep links (?new=1 / ?edit=<id>) are resolved once, from the loaded list.
  const [initial] = useState<{ modal: ModalState; notFound: boolean }>(() => {
    const edit = searchParams.get("edit");
    if (edit) {
      const product = products.find((p) => p.id === edit);
      return product ? { modal: { kind: "edit", id: product.id }, notFound: false } : { modal: null, notFound: true };
    }
    return { modal: searchParams.get("new") === "1" ? { kind: "new" } : null, notFound: false };
  });
  const [modal, setModal] = useState<ModalState>(initial.modal);
  const [notFound, setNotFound] = useState(initial.notFound);

  // Always read the product from the current list so a refresh (e.g. after a stock conflict) updates the form.
  const editProduct = useMemo(
    () => (modal?.kind === "edit" ? (products.find((p) => p.id === modal.id) ?? null) : null),
    [modal, products],
  );
  if (modal?.kind === "edit" && !editProduct) {
    // Product vanished while the modal was open.
    setModal(null);
    setNotFound(true);
  }
  useEffect(() => {
    if (notFound) syncModalUrl(null);
  }, [notFound]);

  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: ADMIN_PRODUCT_PAGE_SIZE });
  const resetPage = () => setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));

  const [sorting, setSorting] = useState<SortingState>([{ id: "updatedAt", desc: true }]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [search, setSearch] = useState("");
  const [globalFilter, setGlobalFilter] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setGlobalFilter(search);
      resetPage();
    }, 150);
    return () => clearTimeout(t);
  }, [search]);

  const openModal = useCallback((next: ModalState) => {
    setNotFound(false);
    setModal(next);
    syncModalUrl(next);
  }, []);
  const closeModal = useCallback(() => {
    setModal(null);
    syncModalUrl(null);
  }, []);
  const dismissNotice = useCallback(() => {
    setNotFound(false);
    syncModalUrl(null);
  }, []);

  const columns = useMemo(
    () => getProductColumns((product) => openModal({ kind: "edit", id: product.id })),
    [openModal],
  );

  // TanStack Table is known to be incompatible with React Compiler memoization; the compiler skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: products,
    columns,
    getRowId: (p) => p.id,
    state: { sorting, columnFilters, globalFilter, pagination },
    autoResetPageIndex: false,
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
    onColumnFiltersChange: (u) => {
      setColumnFilters(u);
      resetPage();
    },
    onGlobalFilterChange: (u) => {
      setGlobalFilter(u);
      resetPage();
    },
    globalFilterFn: nameOrSlug,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const filterValue = (id: string) => (columnFilters.find((f) => f.id === id)?.value as string | undefined) ?? "";
  const setColumnFilter = (id: string, value: string) => table.getColumn(id)?.setFilterValue(value || undefined);
  const hasFilters = Boolean(search || globalFilter || columnFilters.length);
  const clearFilters = () => {
    setSearch("");
    setGlobalFilter("");
    setColumnFilters([]);
    resetPage();
  };

  const total = table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());
  // Clamp when rows shrink (e.g. archiving the last item on the final page).
  if (pagination.pageIndex > pageCount - 1) setPagination((p) => ({ ...p, pageIndex: pageCount - 1 }));
  const pageIndex = Math.min(pagination.pageIndex, pageCount - 1);
  const rows = table.getRowModel().rows;
  const categoryValue = filterValue("category");

  return (
    <div className="flex flex-col gap-5">
      {notFound ? (
        <p
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger"
        >
          <span>Product not found.</span>
          <button type="button" onClick={dismissNotice} className="cursor-pointer underline">
            Dismiss
          </button>
        </p>
      ) : null}

      {modal ? (
        <ProductFormModal
          key={editProduct ? editProduct.id : "new"}
          product={editProduct ?? undefined}
          categories={categories}
          onClose={closeModal}
        />
      ) : null}

      <div
        role="search"
        aria-label="Filter products"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto] lg:items-end"
      >
        <Input
          type="search"
          label="Search"
          placeholder="Name or slug"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          maxLength={100}
          autoComplete="off"
        />
        <Select label="Category" value={categoryValue} onChange={(e) => setColumnFilter("category", e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.status === "active" ? c.name : `${c.name} (${c.status})`}
            </option>
          ))}
        </Select>
        <Select label="Status" value={filterValue("status")} onChange={(e) => setColumnFilter("status", e.target.value)}>
          <option value="">All statuses</option>
          {PRODUCT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </Select>
        <div className="flex gap-2">
          {hasFilters ? (
            <Button variant="outline" icon={<RotateCcw aria-hidden className="size-4" />} onClick={clearFilters}>
              Clear
            </Button>
          ) : null}
          <Button icon={<Plus aria-hidden className="size-4" />} onClick={() => openModal({ kind: "new" })}>
            New product
          </Button>
        </div>
      </div>

      <p role="status" className="text-sm text-ink-muted">
        {total} {total === 1 ? "product" : "products"}
        {globalFilter.trim() ? <> matching &ldquo;{globalFilter.trim()}&rdquo;</> : null}
      </p>

      {products.length === 0 ? (
        <EmptyState
          title="No products yet"
          description="Create your first product to get the store started."
          action={
            <Button icon={<Plus aria-hidden className="size-4" />} onClick={() => openModal({ kind: "new" })}>
              New product
            </Button>
          }
        />
      ) : total === 0 ? (
        <EmptyState
          title="No products match"
          description="Try changing or clearing your filters."
          action={
            <Button icon={<RotateCcw aria-hidden className="size-4" />} onClick={clearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <Table className="min-w-208">
          <TableCaption>Products</TableCaption>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    scope="col"
                    aria-sort={ariaSort(header.column)}
                    className={cn(header.column.columnDef.meta?.headClassName)}
                  >
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {total > ADMIN_PRODUCT_PAGE_SIZE ? (
        <nav aria-label="Pagination" className="flex items-center justify-center gap-3">
          <Button
            variant="outline"
            icon={<ChevronLeft aria-hidden className="size-4" />}
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            Prev
          </Button>
          <span className="text-sm text-ink-muted">
            Page {pageIndex + 1} of {pageCount}
          </span>
          <Button variant="outline" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
            Next
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
