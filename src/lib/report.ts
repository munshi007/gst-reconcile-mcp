/** Turns engine results into compact, readable JSON (amounts in rupees, dates DD-MM-YYYY). */

import { rupees } from "./money.js";
import { totalOf, type Heads, type ItcReport, type RiskItem } from "./itc.js";
import type { Options, Pair, Reason, ReconResult } from "./reconcile.js";
import { taxOf, type Doc } from "./types.js";
import { buildItcBridge, buildTimeLimits } from "./watch.js";

export const DISCLAIMER =
  "Indicative helper output for the taxpayer or their CA to review. Not tax or legal advice. " +
  "ITC eligibility (blocked credits under Sec 17(5), RCM, Rule 42/43 reversals, time limits) needs professional judgement. " +
  "Data is processed in memory for this request only and is not stored.";

const KIND_LABEL = { INV: "invoice", CN: "credit_note", DN: "debit_note" } as const;

function ddmmyyyy(iso?: string): string | undefined {
  if (!iso) return undefined;
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

export function fmtDoc(d: Doc) {
  return {
    ref: d.src === "books" ? `row ${d.ref}` : d.ref,
    supplier_gstin: d.gstin,
    supplier: d.name,
    document_no: d.docNo,
    type: KIND_LABEL[d.kind],
    date: ddmmyyyy(d.dateIso),
    taxable_value: rupees(d.taxable),
    igst: rupees(d.igst),
    cgst: rupees(d.cgst),
    sgst: rupees(d.sgst),
    cess: rupees(d.cess),
    total_tax: rupees(taxOf(d)),
    ...(d.value !== undefined ? { document_value: rupees(d.value) } : {}),
    ...(d.rcm ? { reverse_charge: true } : {}),
    ...(d.itcavl ? { itc_available_per_2b: d.itcavl } : {}),
    ...(d.section ? { gstr2b_section: d.section } : {}),
    ...(d.period ? { gstr2b_period: d.period } : {}),
  };
}

export function fmtHeads(h: Heads) {
  return { igst: rupees(h.igst), cgst: rupees(h.cgst), sgst: rupees(h.sgst), cess: rupees(h.cess), total: rupees(totalOf(h)) };
}

export function reasonText(r: Reason, days?: number): string {
  switch (r) {
    case "taxable_value": return "Taxable value differs";
    case "igst": return "IGST differs";
    case "cgst": return "CGST differs";
    case "sgst": return "SGST differs";
    case "cess": return "Cess differs";
    case "tax_head_swap": return "Tax heads differ (IGST vs CGST+SGST): usually a place-of-supply error in the invoice or the books";
    case "date": return `Document date differs by ${Math.abs(days ?? 0)} day(s)`;
    case "invoice_number_format": return "Document number is written differently in books and GSTR-2B (same invoice by date/amount)";
    case "invoice_number_differs": return "Document number differs but supplier, date and amounts agree";
    case "amended_in_2b": return "GSTR-2B shows an amendment of the number recorded in the books";
    case "same_pan_other_gstin": return "Same number and amounts under another GSTIN of the same PAN (supplier registered in another state, or wrong state used in books)";
    case "gstin_differs": return "Same number and amounts under a different GSTIN (likely a GSTIN typo in the books)";
    case "itc_not_available_in_2b": return "GSTR-2B marks ITC as not available";
    case "ims_rejected": return "Marked Rejected in IMS";
    case "reverse_charge_in_2b": return "GSTR-2B shows reverse charge for this document";
  }
}

const signed = (p: number) => rupees(p);

export function fmtPair(p: Pair) {
  const d = p.diffs;
  return {
    category: p.category,
    books: fmtDoc(p.books),
    gstr2b: fmtDoc(p.gstr2b),
    difference_books_minus_2b: {
      taxable_value: signed(d.taxable),
      igst: signed(d.igst),
      cgst: signed(d.cgst),
      sgst: signed(d.sgst),
      cess: signed(d.cess),
      total_tax: signed(d.tax),
      ...(d.dateDays !== undefined ? { date_days: d.dateDays } : {}),
    },
    reasons: p.reasons.map((r) => reasonText(r, d.dateDays)),
    ...(p.notes.length ? { notes: p.notes } : {}),
  };
}

function cap<T, R>(list: T[], max: number, f: (x: T) => R) {
  return { total: list.length, shown: Math.min(list.length, max), truncated: list.length > max, rows: list.slice(0, max).map(f) };
}

/** Totals net of credit notes (a credit note counts as negative). */
function sumDocs(list: Doc[]) {
  const t = { taxable_value: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  for (const d of list) {
    const sign = d.kind === "CN" ? -1 : 1;
    t.taxable_value += sign * d.taxable;
    t.igst += sign * d.igst;
    t.cgst += sign * d.cgst;
    t.sgst += sign * d.sgst;
    t.cess += sign * d.cess;
  }
  return {
    taxable_value: rupees(t.taxable_value),
    igst: rupees(t.igst),
    cgst: rupees(t.cgst),
    sgst: rupees(t.sgst),
    cess: rupees(t.cess),
    total_tax: rupees(t.igst + t.cgst + t.sgst + t.cess),
    net_of_credit_notes: true,
  };
}

export function fmtRisk(i: RiskItem) {
  return {
    type: i.type,
    books: fmtDoc(i.books),
    ...(i.gstr2b ? { gstr2b: fmtDoc(i.gstr2b) } : {}),
    itc_at_risk: fmtHeads(i.atRisk),
    note: i.note,
  };
}

export interface BuildInput {
  res: ReconResult;
  itc: ItcReport;
  o: Options;
  meta: { recipientGstin?: string; returnPeriod?: string; generatedOn?: string; version?: string };
  counts: { books: number; gstr2b: number };
  warnings: string[];
  notReconciled: Record<string, number>;
  skipped: { books: number; gstr2b: number };
  includeMatched: boolean;
  maxRows: number;
  /** all parsed documents, for date-based checks and the ITC bridge */
  booksDocs: Doc[];
  gstr2bDocs: Doc[];
  /** the date "today" is taken to be, ISO YYYY-MM-DD */
  asOf: string;
}

export function buildReconciliation(x: BuildInput) {
  const { res, itc, o, maxRows } = x;
  const by = (c: Pair["category"]) => res.pairs.filter((p) => p.category === c);
  const matched = by("matched");
  const mismatch = by("mismatch");
  const probable = by("probable");
  const gstinMismatch = by("gstin_mismatch");

  const headline =
    `${x.counts.books} purchase-register rows vs ${x.counts.gstr2b} GSTR-2B documents: ` +
    `${matched.length} matched, ${mismatch.length} with differences, ${probable.length} probable matches, ` +
    `${gstinMismatch.length} GSTIN mismatches, ${res.missingIn2b.length} in books but not in GSTR-2B, ` +
    `${res.missingInBooks.length} in GSTR-2B but not in books. ` +
    `ITC at risk: Rs ${rupees(totalOf(itc.totals)).toLocaleString("en-IN", { minimumFractionDigits: 2 })}.`;

  const ceilWarn = [...x.warnings];
  if (x.skipped.books || x.skipped.gstr2b) {
    ceilWarn.unshift(`${x.skipped.books} purchase-register row(s) and ${x.skipped.gstr2b} GSTR-2B document(s) could not be read and were skipped. Results exclude them.`);
  }

  return {
    headline,
    gstr2b_file: {
      recipient_gstin: x.meta.recipientGstin,
      return_period: x.meta.returnPeriod,
      generated_on: x.meta.generatedOn,
      version: x.meta.version,
    },
    settings: {
      amount_tolerance_rupees: rupees(o.tolerancePaise),
      date_tolerance_days: o.dateToleranceDays,
    },
    summary: {
      purchase_register_rows: x.counts.books,
      gstr2b_documents: x.counts.gstr2b,
      matched: { count: matched.length, books_totals: sumDocs(matched.map((p) => p.books)) },
      matched_with_difference: { count: mismatch.length },
      probable_match: { count: probable.length },
      gstin_mismatch: { count: gstinMismatch.length },
      in_books_not_in_2b: { count: res.missingIn2b.length, totals: sumDocs(res.missingIn2b) },
      in_2b_not_in_books: { count: res.missingInBooks.length, totals: sumDocs(res.missingInBooks) },
      possible_duplicates_in_books: { count: res.duplicatesInBooks.length },
      possible_duplicates_in_2b: { count: res.duplicatesIn2b.length },
      reverse_charge_in_2b_not_in_books: { count: res.rcmIn2b.length },
      reverse_charge_in_books_not_in_2b: { count: res.rcmInBooks.length },
      itc_at_risk: fmtHeads(itc.totals),
    },
    matched_with_difference: cap(mismatch, maxRows, fmtPair),
    probable_matches: cap(probable, maxRows, fmtPair),
    gstin_mismatches: cap(gstinMismatch, maxRows, fmtPair),
    in_books_not_in_2b: cap(res.missingIn2b, maxRows, fmtDoc),
    in_2b_not_in_books: cap(res.missingInBooks, maxRows, fmtDoc),
    possible_duplicates_in_books: cap(res.duplicatesInBooks, maxRows, fmtDoc),
    possible_duplicates_in_2b: cap(res.duplicatesIn2b, maxRows, fmtDoc),
    reverse_charge_in_2b_not_in_books: cap(res.rcmIn2b, maxRows, fmtDoc),
    reverse_charge_in_books_not_in_2b: cap(res.rcmInBooks, maxRows, fmtDoc),
    ...(x.includeMatched ? { matched: cap(matched, maxRows, fmtPair) } : {}),
    gstr2b_sections_not_reconciled: x.notReconciled,
    warnings: ceilWarn,
    next_steps: [
      "Fix GSTIN typos and invoice-number formats in the books for the probable matches and GSTIN mismatches.",
      "Ask suppliers of the 'in books, not in 2B' documents to file or amend their GSTR-1/IFF.",
      "Review duplicates before claiming ITC.",
    ],
    disclaimer: DISCLAIMER,
  };
}

export function buildItcReport(x: BuildInput) {
  const { itc, maxRows } = x;
  return {
    headline:
      `ITC at risk: Rs ${rupees(totalOf(itc.totals)).toLocaleString("en-IN", { minimumFractionDigits: 2 })} ` +
      `across ${itc.items.length} document(s) and ${itc.bySupplier.length} supplier(s).` +
      (itc.needsReview.length > 0 ? ` ${itc.needsReview.length} uncertain pairing(s) need your review and are not in this total.` : ""),
    gstr2b_file: {
      recipient_gstin: x.meta.recipientGstin,
      return_period: x.meta.returnPeriod,
    },
    itc_at_risk_total: fmtHeads(itc.totals),
    by_supplier: cap(itc.bySupplier, maxRows, (s) => ({
      supplier_gstin: s.gstin,
      supplier: s.name,
      documents: s.documents,
      itc_at_risk: fmtHeads(s.atRisk),
    })),
    documents: cap(itc.items, maxRows, fmtRisk),
    needs_review_not_in_total: {
      note: "Pairings resting on weak evidence, or tax booked under a different head. They are NOT counted in the at-risk total. Confirm each one.",
      ...cap(itc.needsReview, maxRows, (r) => ({ why: r.why, ...fmtPair(r.pair) })),
    },
    credit_notes_in_2b_not_in_books: {
      note: "These credit notes reduce ITC. If they are not in the books, ITC may need to be reversed.",
      totals: fmtHeads(itc.reversalNeeded.totals),
      ...cap(itc.reversalNeeded.items, maxRows, fmtDoc),
    },
    in_2b_not_in_books_itc_possibly_unclaimed: {
      note: "These appear in GSTR-2B with ITC available but are not in the purchase register. Check whether they are genuine purchases to record.",
      totals: fmtHeads(itc.unclaimedInBooks.totals),
      ...cap(itc.unclaimedInBooks.items, maxRows, fmtDoc),
    },
    time_limits: buildTimeLimits(x),
    itc_bridge: buildItcBridge(x),
    warnings: x.warnings,
    disclaimer: DISCLAIMER,
  };
}
