/**
 * "ITC at risk": input tax credit the purchase register claims that GSTR-2B does not support.
 *
 * Under Section 16(2)(aa) of the CGST Act (in force since 1 Jan 2022) ITC can be taken only on
 * documents that appear in the recipient's GSTR-2B. The categories below are therefore indicative
 * and for the taxpayer / CA to confirm (blocked credits, RCM, partial reversals need judgement).
 */

import type { Doc } from "./types.js";
import type { Options, Pair, ReconResult } from "./reconcile.js";

export interface Heads {
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

export const emptyHeads = (): Heads => ({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
export const totalOf = (h: Heads): number => h.igst + h.cgst + h.sgst + h.cess;
const addTo = (a: Heads, b: Heads): void => {
  a.igst += b.igst;
  a.cgst += b.cgst;
  a.sgst += b.sgst;
  a.cess += b.cess;
};
const headsOf = (d: Doc): Heads => ({ igst: d.igst, cgst: d.cgst, sgst: d.sgst, cess: d.cess });

export type RiskType =
  | "missing_in_2b"
  | "duplicate_in_books"
  | "excess_over_2b"
  | "itc_unavailable_per_2b";

export interface RiskItem {
  type: RiskType;
  books: Doc;
  gstr2b?: Doc;
  atRisk: Heads;
  note: string;
}

export interface SupplierRisk {
  gstin: string;
  name?: string;
  documents: number;
  atRisk: Heads;
}

export interface ReviewItem {
  pair: Pair;
  why: string;
}

export interface ItcReport {
  items: RiskItem[];
  /** pairings that may be wrong or need a human look; NOT included in the at-risk total */
  needsReview: ReviewItem[];
  totals: Heads;
  bySupplier: SupplierRisk[];
  /** 2B credit notes with no entry in books: ITC may need to be reversed */
  reversalNeeded: { items: Doc[]; totals: Heads };
  /** documents in 2B (ITC available) that are not in books: ITC possibly not yet claimed */
  unclaimedInBooks: { items: Doc[]; totals: Heads };
}

function excess(b: Doc, t: Doc, tol: number): Heads {
  const e = (x: number, y: number) => (x - y > tol ? x - y : 0);
  return { igst: e(b.igst, t.igst), cgst: e(b.cgst, t.cgst), sgst: e(b.sgst, t.sgst), cess: e(b.cess, t.cess) };
}

export function computeItcReport(res: ReconResult, o: Options): ItcReport {
  const items: RiskItem[] = [];
  const needsReview: ReviewItem[] = [];
  const claimsItc = (d: Doc) => d.kind !== "CN" && !d.rcm && totalOf(headsOf(d)) > 0;

  for (const b of res.missingIn2b) {
    if (!claimsItc(b)) continue;
    items.push({
      type: "missing_in_2b",
      books: b,
      atRisk: headsOf(b),
      note: "Not in GSTR-2B. The supplier may not have filed GSTR-1/IFF yet, or you may have left it Pending or Rejected in IMS (those do not flow into GSTR-2B). Check IMS and next month's GSTR-2B; ITC can be taken only once it appears (Sec 16(2)(aa)), within the Sec 16(4) time limit.",
    });
  }
  for (const b of res.duplicatesInBooks) {
    if (!claimsItc(b)) continue;
    items.push({
      type: "duplicate_in_books",
      books: b,
      atRisk: headsOf(b),
      note: "Same supplier invoice number is booked more than once but GSTR-2B has it fewer times. ITC would be claimed twice.",
    });
  }
  for (const p of res.pairs as Pair[]) {
    // pairings that rest on weak evidence: shown for review, not counted as risk
    if (p.reasons.includes("gstin_differs")) {
      needsReview.push({ pair: p, why: "Paired only by invoice number, date and amounts; the supplier GSTIN differs and the PAN differs too. Confirm it is the same invoice (GSTIN typo) before relying on it." });
    } else if (p.reasons.includes("invoice_number_differs")) {
      needsReview.push({ pair: p, why: "Paired only because supplier, date and amounts agree; the invoice number differs. Confirm it is the same invoice." });
    }
    if (p.books.kind === "CN" || p.gstr2b.rcm) continue;
    if (p.reasons.includes("itc_not_available_in_2b") || p.reasons.includes("ims_rejected")) {
      if (totalOf(headsOf(p.books)) > 0) {
        items.push({
          type: "itc_unavailable_per_2b",
          books: p.books,
          gstr2b: p.gstr2b,
          atRisk: headsOf(p.books),
          note: p.notes.join(" ") || "GSTR-2B says ITC is not available for this document.",
        });
      }
      continue;
    }
    if (p.reasons.includes("tax_head_swap")) {
      // Same total credit under a different head is a correction, not lost ITC. Only the excess in total counts.
      const totalExcess = p.diffs.tax;
      if (totalExcess > o.tolerancePaise) {
        const heads = emptyHeads();
        if (p.books.igst > 0) heads.igst = totalExcess;
        else {
          heads.cgst = Math.ceil(totalExcess / 2);
          heads.sgst = totalExcess - heads.cgst;
        }
        items.push({
          type: "excess_over_2b",
          books: p.books,
          gstr2b: p.gstr2b,
          atRisk: heads,
          note: "Tax in the purchase register is higher in total than in GSTR-2B, and the tax head also differs (IGST vs CGST+SGST).",
        });
      } else {
        needsReview.push({ pair: p, why: "Tax is booked under a different head (IGST vs CGST+SGST) than GSTR-2B shows. The total agrees, so no ITC is lost, but the books or the supplier invoice needs correcting." });
      }
      continue;
    }
    const e = excess(p.books, p.gstr2b, o.tolerancePaise);
    if (totalOf(e) > 0) {
      items.push({
        type: "excess_over_2b",
        books: p.books,
        gstr2b: p.gstr2b,
        atRisk: e,
        note: "Tax in the purchase register is higher than the tax shown in GSTR-2B for this document. Only the GSTR-2B amount is supported.",
      });
    }
  }

  const totals = emptyHeads();
  const bySup = new Map<string, SupplierRisk>();
  for (const it of items) {
    addTo(totals, it.atRisk);
    const k = it.books.gstin;
    let s = bySup.get(k);
    if (!s) {
      s = { gstin: k, name: it.books.name, documents: 0, atRisk: emptyHeads() };
      bySup.set(k, s);
    }
    s.documents++;
    addTo(s.atRisk, it.atRisk);
  }
  const bySupplier = [...bySup.values()].sort((a, b) => totalOf(b.atRisk) - totalOf(a.atRisk));

  const reversalItems = res.missingInBooks.filter((t) => t.kind === "CN" && t.itcavl !== "N" && t.ims !== "R");
  const reversalTotals = emptyHeads();
  reversalItems.forEach((t) => addTo(reversalTotals, headsOf(t)));

  const unclaimedItems = res.missingInBooks.filter((t) => t.kind !== "CN" && t.itcavl !== "N" && t.ims !== "R");
  const unclaimedTotals = emptyHeads();
  unclaimedItems.forEach((t) => addTo(unclaimedTotals, headsOf(t)));

  return {
    items,
    needsReview,
    totals,
    bySupplier,
    reversalNeeded: { items: reversalItems, totals: reversalTotals },
    unclaimedInBooks: { items: unclaimedItems, totals: unclaimedTotals },
  };
}
