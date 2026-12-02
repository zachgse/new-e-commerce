"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { Column, ColumnDef } from "@tanstack/react-table";
import { LocalDate } from "@/components/ui/local-date";
import { cn } from "@/lib/utils/cn";
import type { AdminCategory } from "@/features/categories/types";
import { CategoryStatusBadge } from "../status-badges";
import { CategoryRowActions } from "./category-row-actions";

/** Sortable header button; aria-sort is set on the th by the table. */
function SortableHeader({
  column,
  children,
  align = "left",
}: {
  column: Column<AdminCategory, unknown>;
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

export function categoryAriaSort(column: Column<AdminCategory, unknown>) {
  if (!column.getCanSort()) return undefined;
  const s = column.getIsSorted();
  return s === "asc" ? "ascending" : s === "desc" ? "descending" : "none";
}

export function getCategoryColumns(onEdit: (category: AdminCategory) => void): ColumnDef<AdminCategory>[] {
  return [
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
          {row.original.description ? (
            <p className="truncate text-xs text-ink-muted">{row.original.description}</p>
          ) : null}
        </>
      ),
    },
    {
      accessorKey: "slug",
      header: ({ column }) => <SortableHeader column={column}>Slug</SortableHeader>,
      sortingFn: "text",
      enableGlobalFilter: false,
      meta: { className: "text-ink-muted" },
      cell: ({ row }) => <span>/{row.original.slug}</span>,
    },
    {
      accessorKey: "status",
      header: ({ column }) => <SortableHeader column={column}>Status</SortableHeader>,
      sortingFn: "text",
      filterFn: "equalsString",
      enableGlobalFilter: false,
      cell: ({ row }) => <CategoryStatusBadge status={row.original.status} />,
    },
    {
      accessorKey: "productCount",
      header: ({ column }) => (
        <SortableHeader column={column} align="right">
          Products
        </SortableHeader>
      ),
      enableGlobalFilter: false,
      meta: { className: "text-right tabular-nums", headClassName: "text-right" },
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
        <CategoryRowActions
          id={row.original.id}
          name={row.original.name}
          status={row.original.status}
          productCount={row.original.productCount}
          onEdit={() => onEdit(row.original)}
        />
      ),
    },
  ];
}
