import { describe, expect, it } from "vitest";
import { formatMoney, fromCents, toCents } from "@/lib/domain/money";

describe("money (D7, ORD-05 integrity)", () => {
  it("toCents parses exact decimals", () => {
    expect(toCents("12.30")).toBe(1230);
    expect(toCents("12.3")).toBe(1230);
    expect(toCents("12")).toBe(1200);
    expect(toCents("0.07")).toBe(7);
    expect(toCents("0")).toBe(0);
    expect(toCents("-5.50")).toBe(-550);
    expect(toCents(" 1.10 ")).toBe(110);
  });

  it("toCents has no float error", () => {
    expect(toCents("0.29")).toBe(29);
    expect(toCents("1.15")).toBe(115);
    expect(toCents("19.99")).toBe(1999);
  });

  it("toCents normalises negative zero", () => {
    expect(Object.is(toCents("-0.00"), 0)).toBe(true);
  });

  it.each([
    "1.234",
    "1.005",
    "abc",
    "",
    "NaN",
    "Infinity",
    "1e3",
    "1E3",
    "1.5e2",
    ".5",
    "1.",
    "1,000.00",
    "--1",
    "+1",
    "1 2",
  ])("toCents rejects %j", (s) => {
    expect(() => toCents(s)).toThrow(RangeError);
  });

  it("toCents rejects non-strings", () => {
    expect(() => toCents(12.3 as unknown as string)).toThrow(TypeError);
    expect(() => toCents(null as unknown as string)).toThrow(TypeError);
  });

  it("toCents rejects out-of-range amounts", () => {
    expect(() => toCents("99999999999999999999")).toThrow(RangeError);
  });

  it("fromCents formats with 2 places", () => {
    expect(fromCents(1230)).toBe("12.30");
    expect(fromCents(7)).toBe("0.07");
    expect(fromCents(0)).toBe("0.00");
    expect(fromCents(-550)).toBe("-5.50");
    expect(fromCents(-5)).toBe("-0.05");
  });

  it.each([1.5, NaN, Infinity, -Infinity, 2 ** 60])(
    "fromCents rejects %s",
    (n) => {
      expect(() => fromCents(n)).toThrow(RangeError);
    },
  );

  it("round trips", () => {
    for (const c of [0, 1, 9, 10, 99, 100, 101, 123456789, -1, -100, -99999]) {
      expect(toCents(fromCents(c))).toBe(c);
    }
    for (const s of ["0.00", "0.01", "10.00", "1234.56", "-3.20"]) {
      expect(fromCents(toCents(s))).toBe(s);
    }
  });

  it("formatMoney groups thousands and prefixes the peso sign", () => {
    expect(formatMoney(0)).toBe("₱0.00");
    expect(formatMoney(99)).toBe("₱0.99");
    expect(formatMoney(123450)).toBe("₱1,234.50");
    expect(formatMoney(100000000)).toBe("₱1,000,000.00");
    expect(formatMoney(100000)).toBe("₱1,000.00");
    expect(formatMoney(99999)).toBe("₱999.99");
  });

  it("formatMoney handles negatives", () => {
    expect(formatMoney(-123450)).toBe("-₱1,234.50");
    expect(formatMoney(-5)).toBe("-₱0.05");
  });

  it("formatMoney rejects non-integers", () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});
