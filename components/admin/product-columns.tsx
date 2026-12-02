"use client";

import Image from "next/image";
import { ArrowDown, ArrowUp, ArrowUpDown, ImageOff } from "lucide-react";
import type { Column, ColumnDef } from "@tanstack/react-table";
import { LocalDate } from "@/components/ui/local-date";
import { cn } from "@/lib/utils/cn";
import { formatPHP } from "@/lib/utils/format";
import type { AdminProduct } from "@/features/products/admin/types";
import { ProductRowActions } from "./product-row-actions";
import { ProductStatusBadge, StockBadge } from "./status-badges";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    className?: string;
    headClassName?: string;
  }
}

/** Sortable header button; aria-sort is set on the th by the table. */
function SortableHeader({
  column,
  children,
  align = "left",
}: {
  column: Column<AdminProduct, unknown>;
  children: string;
  align?: "left" | "right";
}) {
  const sorted = column.getIsSorted();
  const Icon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <button
      type="button"
      onClick={column.getToggleSortingHandler()}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1 rounded-sm uppercase hover:text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
        align === "right" && "flex-row-reverse",
        sorted && "text-black",
      )}
    >
      {children}
      <Icon aria-hidden className={cn("size-3.5", !sorted && "opacity-50")} />
    </button>
  );
}

export function ariaSort(column: Column<AdminProduct, unknown>) {
  if (!column.getCanSort()) return undefined;
  const s = column.getIsSorted();
  return s === "asc" ? "ascending" : s === "desc" ? "descending" : "none";
}

export function getProductColumns(onEdit: (product: AdminProduct) => void): ColumnDef<AdminProduct>[] {
  return [
    {
      id: "image",
      header: () => <span className="sr-only">Image</span>,
      enableSorting: false,
      enableGlobalFilter: false,
      meta: { headClassName: "w-16" },
      cell: ({ row }) => {
        const p = row.original;
        return (
          <div className="relative size-12 overflow-hidden rounded-md bg-brand-50">
            {p.image ? (
              <Image src={p.image} alt="" fill sizes="48px" className="object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center text-brand-300">
                <ImageOff aria-hidden className="size-5" strokeWidth={1.5} />
                <span className="sr-only">No image</span>
              </div>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "name",
      header: ({ column }) => <SortableHeader column={column}>Name</SortableHeader>,
      sortingFn: "text",
      meta: { className: "max-w-64" },
      cell: ({ row }) => (
        <>
          <button
            type="button"
            onClick={() => onEdit(row.original)}
            className="cursor-pointer text-left font-medium hover:text-brand hover:underline"
          >
            {row.original.name}
          </button>
          <p className="truncate text-xs text-ink-muted">/{row.original.slug}</p>
        </>
      ),
    },
    {
      // Sorts/shows the category name; the filter value is the category id.
      id: "category",
      accessorFn: (p) => p.category,
      header: ({ column }) => <SortableHeader column={column}>Category</SortableHeader>,
      sortingFn: "text",
      filterFn: (row, _id, value: string) => row.original.categoryId === value,
      enableGlobalFilter: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{row.original.category}</span>
          {row.original.categoryStatus !== "active" ? (
            <span className="text-xs text-ink-muted">({row.original.categoryStatus})</span>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "priceCents",
      header: ({ column }) => (
        <SortableHeader column={column} align="right">
          Price
        </SortableHeader>
      ),
      enableGlobalFilter: false,
      meta: { className: "text-right whitespace-nowrap tabular-nums", headClassName: "text-right" },
      cell: ({ row }) => formatPHP(row.original.priceCents),
    },
    {
      accessorKey: "stock",
      header: ({ column }) => <SortableHeader column={column}>Stock</SortableHeader>,
      enableGlobalFilter: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="tabular-nums">{row.original.stock}</span>
          <StockBadge stock={row.original.stock} />
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: ({ column }) => <SortableHeader column={column}>Status</SortableHeader>,
      sortingFn: "text",
      filterFn: "equalsString",
      enableGlobalFilter: false,
      cell: ({ row }) => <ProductStatusBadge status={row.original.status} />,
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <SortableHeader column={column}>Updated</SortableHeader>,
      enableGlobalFilter: false,
      sortDescFirst: true,
      meta: { className: "whitespace-nowrap text-ink-muted" },
      cell: ({ row }) => <LocalDate value={row.original.updatedAt} />,
    },
    {
      id: "actions",
      header: () => "Actions",
      enableSorting: false,
      enableGlobalFilter: false,
      meta: { headClassName: "text-right" },
      cell: ({ row }) => (
        <ProductRowActions
          id={row.original.id}
          name={row.original.name}
          status={row.original.status}
          onEdit={() => onEdit(row.original)}
        />
      ),
    },
  ];
}
