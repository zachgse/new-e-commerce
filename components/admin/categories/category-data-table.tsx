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
import { CATEGORY_STATUSES } from "@/lib/domain/constants";
import { cn } from "@/lib/utils/cn";
import type { AdminCategory } from "@/features/categories/types";
import { categoryAriaSort, getCategoryColumns } from "./category-columns";
import { CategoryFormModal } from "./category-form-modal";

const PAGE_SIZE = 15;

type ModalState = { kind: "new" } | { kind: "edit"; id: string } | null;

const nameOrSlug: FilterFn<AdminCategory> = (row, _id, value: string) => {
  const q = String(value ?? "").trim().toLowerCase();
  if (!q) return true;
  const c = row.original;
  return c.name.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q);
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

export function CategoryDataTable({ categories }: { categories: AdminCategory[] }) {
  const searchParams = useSearchParams();

  // Deep links (?new=1 / ?edit=<id>) are resolved once, from the loaded list.
  const [initial] = useState<{ modal: ModalState; notFound: boolean }>(() => {
    const edit = searchParams.get("edit");
    if (edit) {
      const found = categories.find((c) => c.id === edit);
      return found ? { modal: { kind: "edit", id: found.id }, notFound: false } : { modal: null, notFound: true };
    }
    return { modal: searchParams.get("new") === "1" ? { kind: "new" } : null, notFound: false };
  });
  const [modal, setModal] = useState<ModalState>(initial.modal);
  const [notFound, setNotFound] = useState(initial.notFound);

  const editCategory = useMemo(
    () => (modal?.kind === "edit" ? (categories.find((c) => c.id === modal.id) ?? null) : null),
    [modal, categories],
  );
  if (modal?.kind === "edit" && !editCategory) {
    setModal(null);
    setNotFound(true);
  }
  useEffect(() => {
    if (notFound) syncModalUrl(null);
  }, [notFound]);

  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: PAGE_SIZE });
  const resetPage = () => setPagination((p) => (p.pageIndex === 0 ? p : { ...p, pageIndex: 0 }));

  const [sorting, setSorting] = useState<SortingState>([{ id: "name", desc: false }]);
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
    () => getCategoryColumns((category) => openModal({ kind: "edit", id: category.id })),
    [openModal],
  );

  // TanStack Table is known to be incompatible with React Compiler memoization; the compiler skips this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: categories,
    columns,
    getRowId: (c) => c.id,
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

  const statusValue = (columnFilters.find((f) => f.id === "status")?.value as string | undefined) ?? "";
  const hasFilters = Boolean(search || globalFilter || columnFilters.length);
  const clearFilters = () => {
    setSearch("");
    setGlobalFilter("");
    setColumnFilters([]);
    resetPage();
  };

  const total = table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());
  if (pagination.pageIndex > pageCount - 1) setPagination((p) => ({ ...p, pageIndex: pageCount - 1 }));
  const pageIndex = Math.min(pagination.pageIndex, pageCount - 1);
  const rows = table.getRowModel().rows;

  return (
    <div className="flex flex-col gap-5">
      {notFound ? (
        <p
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/30 bg-red-50 px-3 py-2 text-sm text-danger"
        >
          <span>Category not found.</span>
          <button type="button" onClick={dismissNotice} className="cursor-pointer underline">
            Dismiss
          </button>
        </p>
      ) : null}

      {modal ? (
        <CategoryFormModal
          key={editCategory ? editCategory.id : "new"}
          category={editCategory ?? undefined}
          onClose={closeModal}
        />
      ) : null}

      <div
        role="search"
        aria-label="Filter categories"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_auto] lg:items-end"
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
        <Select
          label="Status"
          value={statusValue}
          onChange={(e) => table.getColumn("status")?.setFilterValue(e.target.value || undefined)}
        >
          <option value="">All statuses</option>
          {CATEGORY_STATUSES.map((s) => (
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
            New category
          </Button>
        </div>
      </div>

      <p role="status" className="text-sm text-ink-muted">
        {total} {total === 1 ? "category" : "categories"}
        {globalFilter.trim() ? <> matching &ldquo;{globalFilter.trim()}&rdquo;</> : null}
      </p>

      {categories.length === 0 ? (
        <EmptyState
          title="No categories yet"
          description="Create a category before adding products."
          action={
            <Button icon={<Plus aria-hidden className="size-4" />} onClick={() => openModal({ kind: "new" })}>
              New category
            </Button>
          }
        />
      ) : total === 0 ? (
        <EmptyState
          title="No categories match"
          description="Try changing or clearing your filters."
          action={
            <Button icon={<RotateCcw aria-hidden className="size-4" />} onClick={clearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <Table className="min-w-160">
          <TableCaption>Categories</TableCaption>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    scope="col"
                    aria-sort={categoryAriaSort(header.column)}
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

      {total > PAGE_SIZE ? (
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
