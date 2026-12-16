/** Pure tool functions: business logic only, no MCP dependency (easy to unit test). */

import { parseBooks } from "./lib/books.js";
import { parseDate } from "./lib/dates.js";
import { parseGstr2b } from "./lib/gstr2b.js";
import { validateGstin, type GstinReport } from "./lib/gstin.js";
import { computeItcReport } from "./lib/itc.js";
import { ParseError } from "./lib/money.js";
import { reconcile, type Options } from "./lib/reconcile.js";
import { buildFollowup } from "./lib/followup.js";
import { buildItcReport, buildReconciliation, DISCLAIMER, type BuildInput } from "./lib/report.js";
import { sampleGstr2b, samplePurchaseRegisterCsv, SAMPLE_EXPECTED } from "./sample.js";

export { ParseError };

export const MAX_INPUT_CHARS = 8_000_000;

export interface ReconArgs {
  gstr2b: unknown;
  purchase_register: unknown;
  tolerance_rupees?: number;
  date_tolerance_days?: number;
  include_matched?: boolean;
  max_rows?: number;
  /** Internal: input size cap in characters. Hosted default 8 MB; local file mode raises it. */
  max_input_chars?: number;
  /** "Today" for deadline checks: DD-MM-YYYY or YYYY-MM-DD. Default: the current date. */
  as_of?: string;
}

function sizeGuard(name: string, v: unknown, cap: number): void {
  if (typeof v === "string" && v.length > cap) {
    throw new ParseError(`${name} is larger than ${cap / 1_000_000} MB. Split it (for example by month) and run again.`);
  }
}

function prepare(args: ReconArgs): BuildInput {
  const cap = args.max_input_chars ?? MAX_INPUT_CHARS;
  sizeGuard("gstr2b", args.gstr2b, cap);
  sizeGuard("purchase_register", args.purchase_register, cap);

  const tolRupees = args.tolerance_rupees ?? 1;
  if (!(tolRupees >= 0 && tolRupees <= 100)) throw new ParseError("tolerance_rupees must be between 0 and 100");
  const dateTol = args.date_tolerance_days ?? 3;
  if (!(dateTol >= 0 && dateTol <= 365)) throw new ParseError("date_tolerance_days must be between 0 and 365");
  const o: Options = { tolerancePaise: Math.round(tolRupees * 100), dateToleranceDays: Math.round(dateTol) };
  const maxRows = Math.min(Math.max(Math.floor(args.max_rows ?? 50), 1), 500);

  let asOf = new Date().toISOString().slice(0, 10);
  if (args.as_of !== undefined) {
    const p = parseDate(args.as_of);
    if (!p) throw new ParseError("as_of must be a date such as 31-12-2026 or 2026-12-31");
    asOf = p.iso;
  }

  const b = parseBooks(args.purchase_register);
  const t = parseGstr2b(args.gstr2b);
  const res = reconcile(b.docs, t.docs, o);
  const itc = computeItcReport(res, o);

  const warnings = [...b.warnings.map((w) => `Purchase register: ${w}`), ...t.warnings.map((w) => `GSTR-2B: ${w}`)];

  // data-quality checks on the purchase register
  const badGstins = new Set<string>();
  for (const d of b.docs) if (!validateGstin(d.gstin).valid) badGstins.add(d.gstin);
  if (badGstins.size > 0) {
    const list = [...badGstins].slice(0, 10).join(", ");
    warnings.push(
      `${badGstins.size} supplier GSTIN(s) in the purchase register fail the format/checksum test (probable typos): ${list}${badGstins.size > 10 ? ", ..." : ""}`,
    );
  }
  if (t.meta.recipientGstin && !validateGstin(t.meta.recipientGstin).valid) {
    warnings.push(`The GSTR-2B file's own GSTIN (${t.meta.recipientGstin}) fails the checksum test; check that the file is complete.`);
  }

  // Tally records purchase returns as "Debit Note" vouchers; GSTR-2B shows the same thing as the supplier's credit note
  const bCn = b.docs.filter((d) => d.kind === "CN").length;
  const tCn = t.docs.filter((d) => d.kind === "CN").length;
  const unmatchedBooksDn = res.missingIn2b.filter((d) => d.kind === "DN").length;
  const unmatchedTwoBCn = res.missingInBooks.filter((d) => d.kind === "CN").length;
  if (unmatchedTwoBCn > 0 && (bCn === 0 || unmatchedBooksDn > 0)) {
    warnings.push(
      `GSTR-2B has ${unmatchedTwoBCn} credit note(s) not found in the purchase register` +
        (unmatchedBooksDn > 0 ? ` and the register has ${unmatchedBooksDn} unmatched debit note(s)` : bCn === 0 ? " and the register contains no credit notes" : "") +
        '. If your accounting software records purchase returns as "Debit Note" (Tally does), set their Document Type to "Credit Note" and run again.',
    );
  }
  if (t.meta.returnPeriod && /^\d{6}$/.test(t.meta.returnPeriod)) {
    const periodStart = `${t.meta.returnPeriod.slice(2)}-${t.meta.returnPeriod.slice(0, 2)}-01`;
    const cutoff = new Date(Date.parse(periodStart + "T00:00:00Z"));
    cutoff.setUTCMonth(cutoff.getUTCMonth() - 3);
    const cutoffIso = cutoff.toISOString().slice(0, 10);
    const dated = b.docs.filter((d) => d.dateIso);
    const old = dated.filter((d) => (d.dateIso as string) < cutoffIso).length;
    if (dated.length > 0 && old / dated.length > 0.3) {
      warnings.push(
        `${old} of ${dated.length} purchase-register rows are dated more than 3 months before the GSTR-2B period (${t.meta.returnPeriod.slice(0, 2)}/${t.meta.returnPeriod.slice(2)}). Invoices already claimed through earlier returns will appear as "in books, not in GSTR-2B". Use a register for the same period for a meaningful ITC-at-risk figure.`,
      );
    }
  }

  return {
    res,
    itc,
    o,
    meta: t.meta,
    counts: { books: b.docs.length, gstr2b: t.docs.length },
    warnings,
    notReconciled: t.notReconciled,
    skipped: { books: b.skippedRows, gstr2b: t.skippedRows },
    includeMatched: args.include_matched ?? false,
    maxRows,
    booksDocs: b.docs,
    gstr2bDocs: t.docs,
    asOf,
  };
}

export function reconcileGstr2b(args: ReconArgs) {
  return buildReconciliation(prepare(args));
}

export function itcAtRisk(args: ReconArgs) {
  return buildItcReport(prepare(args));
}

export function supplierFollowup(args: ReconArgs & { max_suppliers?: number }) {
  const n = Math.min(Math.max(Math.floor(args.max_suppliers ?? 25), 1), 200);
  return buildFollowup(prepare(args), n);
}

export function checkGstins(input: string | string[]): { results: GstinReport[]; disclaimer: string } {
  const list = (Array.isArray(input) ? input : input.split(/[\s,;]+/)).map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) throw new ParseError("Give at least one GSTIN");
  if (list.length > 200) throw new ParseError("At most 200 GSTINs per call");
  return {
    results: list.map(validateGstin),
    disclaimer:
      "Checks format and checksum only. It does not confirm that the GSTIN is registered or active; verify that on the GST portal's 'Search Taxpayer' page.",
  };
}

export function getSampleData() {
  return {
    about:
      "Fictional data (names, GSTINs and invoices are made up; GSTINs carry valid checksums). Pass `gstr2b` and `purchase_register` below to reconcile_gstr2b or itc_at_risk to see every kind of result.",
    gstr2b: sampleGstr2b(),
    purchase_register_csv: samplePurchaseRegisterCsv(),
    purchase_register_columns:
      "Required: Supplier GSTIN, Invoice No, a Taxable Value (or Invoice Value) column and at least one of IGST / CGST / SGST / Cess. Optional: Supplier Name, Invoice Date (DD-MM-YYYY), Invoice Value, Document Type (Invoice / Credit Note / Debit Note), Reverse Charge (Y/N). Header names are matched loosely, so exports from Tally, Zoho Books, Busy or Excel usually work as they are.",
    expected_result: SAMPLE_EXPECTED,
    disclaimer: DISCLAIMER,
  };
}
