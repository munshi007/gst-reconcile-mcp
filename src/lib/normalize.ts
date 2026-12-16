/**
 * Invoice-number normalisation.
 *
 * Suppliers and accountants write the same number differently ("INV/0045/24-25", "inv-45", "45").
 * normalizeDocNo is conservative (keeps letters and digits, removes separators and leading zeros
 * of digit runs). strongDocNo is aggressive (financial-year tags removed, digits only) and is only
 * ever used together with an amount check.
 */

export function normalizeDocNo(raw: string): string {
  return String(raw ?? "")
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/\d+/g, (run) => run.replace(/^0+(?=\d)/, "")) // strip leading zeros per digit run
    .replace(/[^A-Z0-9]/g, "");
}

// Financial-year tags: "24-25", "2024-25", "2024-2025", "24/25". A tag is only removed when the two
// years are consecutive, so "45/24-25" loses "24-25" (not "45/24"). "2425" is NOT stripped (too ambiguous).
const FY_TAG = /(?<!\d)((?:20)?\d{2})\s*[-/]\s*((?:20)?\d{2})(?!\d)/y;

function stripFyTags(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    FY_TAG.lastIndex = i;
    const m = FY_TAG.exec(s);
    if (m) {
      const a = parseInt(m[1].slice(-2), 10);
      const b = parseInt(m[2].slice(-2), 10);
      if ((a + 1) % 100 === b) {
        out += " ";
        i += m[0].length;
        continue;
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

export function strongDocNo(raw: string): string {
  const digits = stripFyTags(String(raw ?? "")).replace(/\D+/g, "");
  return digits.replace(/^0+(?=\d)/, "");
}

export function fyCompatible(a?: string, b?: string): boolean {
  return !a || !b || a === b;
}

/** Digit runs of a document number with leading zeros removed, e.g. "12/003" -> "12,3". Guards against
 *  separator removal merging different numbers ("12/3" and "1/23" both become "123"). */
export function digitRuns(raw: string): string {
  return (String(raw ?? "").match(/\d+/g) ?? []).map((r) => r.replace(/^0+(?=\d)/, "")).join(",");
}
