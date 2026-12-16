/**
 * Date parsing. Indian files use day-first dates (DD-MM-YYYY). ISO (YYYY-MM-DD),
 * "08-Nov-2024" and Excel serial numbers are also accepted.
 */

export interface ParsedDate {
  iso: string; // YYYY-MM-DD
  fy: string; // Indian financial year, e.g. "2024-25"
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function build(y: number, m: number, d: number): ParsedDate | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const startYear = m >= 4 ? y : y - 1;
  const fy = `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return { iso, fy };
}

function fullYear(y: number): number {
  return y < 100 ? 2000 + y : y;
}

export function parseDate(value: unknown): ParsedDate | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    // Excel serial date (1900 system)
    if (value >= 20000 && value <= 80000) {
      const ms = Date.UTC(1899, 11, 30) + Math.round(value) * 86400000;
      const dt = new Date(ms);
      return build(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
    return null;
  }
  if (typeof value !== "string") return null;
  if (value.length > 64) return null; // no real date is this long; also bounds regex work
  let s = value.trim();
  if (s === "") return null;
  // drop a time part ("2024-11-08T00:00:00", "08-11-2024 10:30")
  s = s.replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm|z)?.*$/i, "").trim();

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return build(+m[1], +m[2], +m[3]);

  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) return build(fullYear(+m[3]), +m[2], +m[1]); // day first

  m = /^(\d{1,2})[-/ .]([A-Za-z]{3,9})[-/ .,]+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mon) return build(fullYear(+m[3]), mon, +m[1]);
  }

  if (/^\d{5}$/.test(s)) return parseDate(Number(s));
  return null;
}

export function daysBetween(isoA: string, isoB: string): number {
  const a = Date.parse(isoA + "T00:00:00Z");
  const b = Date.parse(isoB + "T00:00:00Z");
  return Math.round((a - b) / 86400000);
}
