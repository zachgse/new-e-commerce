import { fromCents } from "@/lib/domain/money";
import type { AssistantTable, TableCell, TableColumn } from "./protocol";

// Client-safe CSV builder. Built from tool-result rows only (AI-05).

/**
 * Spreadsheet formula guard: a text cell that starts with = + - @ (or a tab /
 * carriage return) is prefixed with an apostrophe so Excel/Sheets treat it as
 * text instead of a formula.
 */
export function guardFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** RFC 4180 quoting: wrap in quotes when the cell has a comma, quote or newline. */
export function escapeCsv(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvCell(value: TableCell, type: TableColumn["type"]): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    // Numbers are written bare (a negative number is a number, not a formula).
    return type === "money" && Number.isSafeInteger(value) ? fromCents(value) : String(value);
  }
  return escapeCsv(guardFormula(value));
}

/** CSV text with a header row, CRLF line endings, UTF-8 BOM added by the caller. */
export function tableToCsv(table: Pick<AssistantTable, "columns" | "rows">): string {
  const header = table.columns.map((c) => escapeCsv(guardFormula(c.label))).join(",");
  const lines = table.rows.map((row) =>
    table.columns.map((c) => csvCell(row[c.key] ?? null, c.type)).join(","),
  );
  return [header, ...lines].join("\r\n") + "\r\n";
}
