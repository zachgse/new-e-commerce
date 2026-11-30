// Money helpers (decisions.md D7). DB stores DECIMAL(12,2) as strings;
// application arithmetic uses integer cents. Never use float math on money.

const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/** Parse a decimal string like "12.30" into integer cents (1230). Exact. */
export function toCents(decimal: string): number {
  if (typeof decimal !== "string") {
    throw new TypeError("toCents expects a decimal string");
  }
  const m = DECIMAL_RE.exec(decimal.trim());
  if (!m) throw new RangeError(`Invalid money amount: "${decimal}"`);
  const [, neg, whole, frac = ""] = m;
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Money amount out of range: "${decimal}"`);
  }
  return neg && cents !== 0 ? -cents : cents;
}

/** Integer cents -> decimal string with exactly 2 places ("12.30"). */
export function fromCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Cents must be a safe integer, got ${cents}`);
  }
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** Format integer cents for display in PHP, e.g. "₱1,234.50". */
export function formatMoney(cents: number): string {
  const s = fromCents(Math.abs(cents));
  const [whole, frac] = s.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}₱${grouped}.${frac}`;
}
