/**
 * Money helpers. All internal amounts are integer paise (1 rupee = 100 paise)
 * so that sums and comparisons never suffer floating point drift.
 */

export class ParseError extends Error {}

/**
 * Parse a number or a messy string such as "₹ 1,23,456.50", "(1,200.00)" or "1200 Cr"
 * into integer paise.
 *   - returns null for blank cells
 *   - treats "-" as zero (accounting convention)
 *   - throws ParseError on text that is not a number
 */
export function parseMoney(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ParseError(`not a finite number: ${value}`);
    return Math.round(value * 100);
  }
  if (typeof value !== "string") {
    throw new ParseError(`unsupported amount type: ${typeof value}`);
  }
  if (value.length > 64) throw new ParseError(`not a number: "${value.slice(0, 20)}..." (too long)`);
  let s = value.trim();
  if (s === "") return null;
  if (s === "-" || s === "—" || s === "–") return 0;

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  // strip currency markers and Dr/Cr suffixes
  s = s.replace(/₹|rs\.?|inr/gi, "").replace(/\b(dr|cr)\.?$/i, "").trim();
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }
  s = s.replace(/[,\s]/g, "");
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(s)) {
    throw new ParseError(`not a number: "${value.slice(0, 40)}"`);
  }
  const n = Math.round(parseFloat(s) * 100);
  return negative ? -n : n;
}

/** paise -> rupees, rounded to 2 decimals, for output. */
export function rupees(paise: number): number {
  return Math.round(paise) / 100;
}
