/**
 * Date-based checks and an arithmetic bridge. Rules used (each is stated in the output so a CA can verify):
 *  - Sec 16(4) CGST: ITC on an invoice can be taken only up to 30 November following the end of the financial
 *    year of the invoice (for FY 2017-18 to 2020-21, relief to 30 Nov 2021 under Sec 16(5)).
 *  - Rule 37: ITC is reversed if the supplier is not paid within 180 days of the invoice date.
 * Payment dates are not in the input, so the 180-day check is a reminder, not a finding.
 */

import { rupees } from "./money.js";
import { totalOf } from "./itc.js";
import { fmtDoc, type BuildInput } from "./report.js";
import { taxOf, type Doc } from "./types.js";

const DAY = 86_400_000;
const days = (isoA: string, isoB: string) => Math.round((Date.parse(isoA + "T00:00:00Z") - Date.parse(isoB + "T00:00:00Z")) / DAY);

/** Last date to take ITC on an invoice dated `dateIso`. */
export function itcDeadline(dateIso: string): { deadline: string; basis: string } {
  const [y, m] = dateIso.split("-").map(Number);
  const fyStart = m >= 4 ? y : y - 1;
  if (fyStart <= 2020) {
    return { deadline: "2021-11-30", basis: "FY 2017-18 to 2020-21: relief under Sec 16(5), ITC allowed in returns filed up to 30-11-2021" };
  }
  return { deadline: `${fyStart + 1}-11-30`, basis: "Sec 16(4): 30 November following the end of the financial year of the invoice" };
}

const dmy = (iso: string) => iso.split("-").reverse().join("-");

export function buildTimeLimits(x: BuildInput, soonDays = 90) {
  const { itc, asOf, maxRows } = x;
  const cap = <T>(list: T[]) => ({ total: list.length, shown: Math.min(list.length, maxRows), truncated: list.length > maxRows, rows: list.slice(0, maxRows) });

  // 1) Sec 16(4) deadline watch: documents where ITC is not yet claimable
  const candidates: Array<{ source: string; doc: Doc; tax: number }> = [
    ...itc.items.filter((i) => i.type === "missing_in_2b").map((i) => ({ source: "in your books, not in GSTR-2B", doc: i.books, tax: totalOf(i.atRisk) })),
    ...itc.unclaimedInBooks.items.map((d) => ({ source: "in GSTR-2B, not in your books", doc: d, tax: taxOf(d) })),
  ];
  let undated = 0;
  const watch = [];
  for (const c of candidates) {
    if (!c.doc.dateIso) {
      undated++;
      continue;
    }
    const dl = itcDeadline(c.doc.dateIso);
    const left = days(dl.deadline, asOf);
    if (left > soonDays) continue;
    watch.push({
      status: left < 0 ? "deadline_passed" : "due_soon",
      days_left: left,
      last_date_to_claim: dmy(dl.deadline),
      where: c.source,
      itc: rupees(c.tax),
      document: fmtDoc(c.doc),
    });
  }
  watch.sort((a, b) => a.days_left - b.days_left);
  const passed = watch.filter((w) => w.status === "deadline_passed");
  const itcPassed = passed.reduce((a, w) => a + w.itc, 0);

  // 2) Rule 37 reminder: books invoices older than 180 days
  const old = x.booksDocs
    .filter((d) => d.kind !== "CN" && !d.rcm && d.dateIso && taxOf(d) > 0 && days(asOf, d.dateIso) > 180)
    .sort((a, b) => taxOf(b) - taxOf(a));
  const oldTotal = old.reduce((a, d) => a + taxOf(d), 0);

  return {
    as_of: dmy(asOf),
    sec_16_4_deadline_watch: {
      note: "Documents whose ITC is not yet claimable (missing in GSTR-2B, or not booked) and whose last date to take ITC has passed or is within 90 days. Rule: Sec 16(4) CGST, 30 November following the end of the invoice's financial year. Confirm with your CA, especially for older years.",
      deadline_passed: { count: passed.length, itc_rupees: Math.round(itcPassed * 100) / 100 },
      due_within_90_days: { count: watch.length - passed.length },
      documents_without_date_not_checked: undated,
      ...cap(watch),
    },
    rule_37_payment_check: {
      note: "Under Rule 37, ITC must be reversed (with interest) if the supplier has not been paid within 180 days of the invoice date, and can be re-claimed once paid. Payment dates are not in your files, so this lists invoices older than 180 days for you to confirm payment. It is a reminder, not a finding.",
      invoices_older_than_180_days: old.length,
      tax_on_them_rupees: rupees(oldTotal),
      ...cap(old.map((d) => ({ ...fmtDoc(d), age_days: days(asOf, d.dateIso as string) }))),
    },
  };
}

/** Plain arithmetic: how the ITC in books relates to ITC available in GSTR-2B. Credit notes are subtracted. */
export function buildItcBridge(x: BuildInput) {
  const signed = (docs: Doc[]) => docs.reduce((a, d) => a + (d.kind === "CN" ? -1 : 1) * taxOf(d), 0);
  const booksItc = signed(x.booksDocs.filter((d) => !d.rcm));
  const atRisk = totalOf(x.itc.totals);
  const available2b = signed(x.gstr2bDocs.filter((d) => !d.rcm && d.itcavl !== "N" && d.ims !== "R"));
  const supported = booksItc - atRisk;
  const unbooked = signed(x.itc.unclaimedInBooks.items);
  const creditNotes = signed(x.itc.reversalNeeded.items); // negative
  return {
    note: "Indicative arithmetic, not a GSTR-3B figure. Reverse-charge documents are left out of both sides. Differences can also come from period timing and documents that are in only one file.",
    itc_in_purchase_register: rupees(booksItc),
    less_itc_at_risk: rupees(atRisk),
    itc_supported_by_gstr2b: rupees(supported),
    itc_available_per_gstr2b: rupees(available2b),
    gstr2b_available_minus_supported: rupees(available2b - supported),
    explained_by: {
      gstr2b_documents_not_in_books_itc_available: rupees(unbooked),
      credit_notes_in_gstr2b_not_in_books: rupees(creditNotes),
      unexplained_remainder: rupees(available2b - supported - unbooked - creditNotes),
    },
  };
}
