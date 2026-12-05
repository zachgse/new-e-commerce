// CSV export (AI-05): RFC 4180 quoting, formula-injection guard, money in decimals.
import { describe, expect, it } from "vitest";
import { csvCell, escapeCsv, guardFormula, tableToCsv } from "@/features/admin-assistant/csv";
import type { AssistantTable } from "@/features/admin-assistant/protocol";

describe("escapeCsv (RFC 4180)", () => {
  it("leaves plain text unquoted", () => {
    expect(escapeCsv("plain text")).toBe("plain text");
    expect(escapeCsv("")).toBe("");
  });
  it("quotes cells with a comma, double quote, LF or CR; doubles embedded quotes", () => {
    expect(escapeCsv("a,b")).toBe('"a,b"');
    expect(escapeCsv('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsv("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsv("line1\r\nline2")).toBe('"line1\r\nline2"');
    expect(escapeCsv("a\rb")).toBe('"a\rb"');
  });
});

describe("guardFormula (CSV injection)", () => {
  it.each(["=SUM(A1)", "+1+1", "-2+3", "@cmd", "\tTabbed", "\rReturn"])("prefixes %j with an apostrophe", (v) => {
    expect(guardFormula(v)).toBe(`'${v}`);
  });
  it("leaves safe text, and leading characters elsewhere, alone", () => {
    expect(guardFormula("Normal")).toBe("Normal");
    expect(guardFormula("a=b")).toBe("a=b");
    expect(guardFormula("1-2")).toBe("1-2");
    expect(guardFormula("")).toBe("");
  });
});

describe("csvCell", () => {
  it("null and undefined are empty", () => {
    expect(csvCell(null, "text")).toBe("");
    expect(csvCell(undefined as never, "money")).toBe("");
  });
  it("money cents become a decimal string; other numbers stay bare", () => {
    expect(csvCell(12345, "money")).toBe("123.45");
    expect(csvCell(5, "money")).toBe("0.05");
    expect(csvCell(0, "money")).toBe("0.00");
    expect(csvCell(7, "number")).toBe("7");
  });
  it("a negative number is a number, not a formula (no apostrophe)", () => {
    expect(csvCell(-3, "number")).toBe("-3");
  });
  it("non-finite numbers are empty", () => {
    expect(csvCell(Number.NaN, "number")).toBe("");
    expect(csvCell(Number.POSITIVE_INFINITY, "money")).toBe("");
  });
  it("guards first, then quotes: =HYPERLINK(\"x\",\"y\") becomes a quoted, apostrophe-prefixed cell", () => {
    expect(csvCell('=HYPERLINK("x","y")', "text")).toBe('"\'=HYPERLINK(""x"",""y"")"');
  });
});

describe("tableToCsv", () => {
  const table: Pick<AssistantTable, "columns" | "rows"> = {
    columns: [
      { key: "name", label: "Product", type: "text" },
      { key: "units", label: "Units, sold", type: "number" },
      { key: "revenue", label: "Revenue", type: "money" },
    ],
    rows: [
      { name: "Plain", units: 2, revenue: 150000 },
      { name: 'Quote "q", comma', units: 0, revenue: 99 },
      { name: "=cmd|' /C calc'!A0", units: 1, revenue: null },
    ],
  };

  it("writes a header, CRLF line endings and a trailing CRLF", () => {
    const csv = tableToCsv(table);
    expect(csv).toBe(
      [
        'Product,"Units, sold",Revenue',
        "Plain,2,1500.00",
        '"Quote ""q"", comma",0,0.99',
        "'=cmd|' /C calc'!A0,1,",
      ].join("\r\n") + "\r\n",
    );
  });

  it("guards formula-looking headers too", () => {
    const csv = tableToCsv({ columns: [{ key: "k", label: "=evil", type: "text" }], rows: [] });
    expect(csv).toBe("'=evil\r\n");
  });

  it("a missing key in a row is an empty cell", () => {
    const csv = tableToCsv({ columns: table.columns, rows: [{ name: "Only" }] });
    expect(csv.split("\r\n")[1]).toBe("Only,,");
  });

  it("an empty table is just the header", () => {
    expect(tableToCsv({ columns: table.columns, rows: [] })).toBe('Product,"Units, sold",Revenue\r\n');
  });
});
