"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { tableToCsv } from "@/features/admin-assistant/csv";
import type { AssistantTable, TableCell as Cell, TableColumn } from "@/features/admin-assistant/protocol";
import { formatPHP } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";

function display(value: Cell, type: TableColumn["type"]): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (type === "money" && Number.isSafeInteger(value)) return formatPHP(value);
    return value.toLocaleString("en-US");
  }
  return value;
}

function fileName(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "report"}.csv`;
}

/** A tool-result table with a CSV download. Cells are plain text (React-escaped). */
export function AssistantTableView({ table }: { table: AssistantTable }) {
  function download() {
    // BOM so Excel reads UTF-8 (the peso sign, accented names).
    const blob = new Blob(["\uFEFF", tableToCsv(table)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName(table.title);
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-2 text-black">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-xs font-semibold">{table.title}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={download}
          disabled={table.rows.length === 0}
          icon={<Download aria-hidden className="size-4" />}
          className="shrink-0"
        >
          Download CSV
        </Button>
      </div>
      {table.rows.length === 0 ? (
        <p className="rounded-md border border-line bg-white px-3 py-2 text-xs text-ink-muted">No results.</p>
      ) : (
        <Table containerClassName="max-h-72 overflow-y-auto bg-white" className="text-xs">
          <TableCaption>{table.title}</TableCaption>
          <TableHeader className="sticky top-0">
            <TableRow>
              {table.columns.map((c) => (
                <TableHead
                  key={c.key}
                  scope="col"
                  className={cn("px-2 py-1.5 whitespace-nowrap", c.type !== "text" && "text-right")}
                >
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map((row, i) => (
              <TableRow key={i}>
                {table.columns.map((c) => (
                  <TableCell
                    key={c.key}
                    className={cn("px-2 py-1.5", c.type === "text" ? "break-words" : "text-right whitespace-nowrap tabular-nums")}
                  >
                    {display(row[c.key] ?? null, c.type)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
