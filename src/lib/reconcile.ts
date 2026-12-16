/**
 * Reconciliation engine: purchase register ("books") vs GSTR-2B.
 *
 * Passes (each pass only sees rows the earlier passes left over):
 *   A  exact key: same supplier GSTIN + document kind + normalised number, financial year compatible.
 *      -> "matched" if every amount is within tolerance, else "mismatch" with reasons.
 *      Extra rows with the same key are "possible duplicates".
 *   B  probable: same GSTIN + kind, but the number is written differently (financial-year tags,
 *      prefixes) or differs while date and amounts agree, or GSTR-2B shows an amendment of the
 *      number in the books. Amounts must agree (amendments excepted).
 *   C  GSTIN mismatch: same invoice number and amounts but a different supplier GSTIN
 *      (typo, or same PAN registered in another state).
 *   rest: books rows left over = "missing in 2B"; 2B rows left over = "missing in books".
 *      Reverse-charge rows are reported separately because they legitimately do not pair up.
 *
 * Passes B and C pick the best candidates globally (best tier first, then closest amounts), so the
 * result does not depend on row order. Candidates come from hash indexes, so run time stays near
 * linear even when one supplier has tens of thousands of documents.
 */

import { ParseError } from "./money.js";
import { daysBetween } from "./dates.js";
import { panOf } from "./gstin.js";
import { digitRuns, fyCompatible, normalizeDocNo, strongDocNo } from "./normalize.js";
import { taxOf, type Doc } from "./types.js";

export interface Options {
  /** per-field tolerance in paise */
  tolerancePaise: number;
  dateToleranceDays: number;
}

export interface Diffs {
  /** books minus GSTR-2B, in paise */
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  tax: number;
  value?: number;
  dateDays?: number;
}

export type PairCategory = "matched" | "mismatch" | "probable" | "gstin_mismatch";

export type Reason =
  | "taxable_value"
  | "igst"
  | "cgst"
  | "sgst"
  | "cess"
  | "tax_head_swap"
  | "date"
  | "invoice_number_format"
  | "invoice_number_differs"
  | "amended_in_2b"
  | "same_pan_other_gstin"
  | "gstin_differs"
  | "itc_not_available_in_2b"
  | "ims_rejected"
  | "reverse_charge_in_2b";

export interface Pair {
  category: PairCategory;
  books: Doc;
  gstr2b: Doc;
  diffs: Diffs;
  reasons: Reason[];
  /** extra explanation (e.g. ITC availability reason from 2B) */
  notes: string[];
}

export interface ReconResult {
  pairs: Pair[];
  missingIn2b: Doc[];
  missingInBooks: Doc[];
  duplicatesInBooks: Doc[];
  duplicatesIn2b: Doc[];
  rcmIn2b: Doc[];
  rcmInBooks: Doc[];
}

/** Hard limits so one request cannot monopolise the process. */
const MAX_GROUP_PRODUCT = 40_000; // books x 2B rows sharing one supplier + invoice number
const MAX_BUCKET_SCAN = 200; // candidates examined per index bucket

export function diffOf(b: Doc, t: Doc): Diffs {
  const d: Diffs = {
    taxable: b.taxable - t.taxable,
    igst: b.igst - t.igst,
    cgst: b.cgst - t.cgst,
    sgst: b.sgst - t.sgst,
    cess: b.cess - t.cess,
    tax: taxOf(b) - taxOf(t),
  };
  if (b.value !== undefined && t.value !== undefined) d.value = b.value - t.value;
  if (b.dateIso && t.dateIso) d.dateDays = daysBetween(b.dateIso, t.dateIso);
  return d;
}

function reasonsFor(b: Doc, t: Doc, d: Diffs, o: Options): Reason[] {
  const r: Reason[] = [];
  const tol = o.tolerancePaise;
  if (Math.abs(d.taxable) > tol) r.push("taxable_value");
  if (Math.abs(d.igst) > tol) r.push("igst");
  if (Math.abs(d.cgst) > tol) r.push("cgst");
  if (Math.abs(d.sgst) > tol) r.push("sgst");
  if (Math.abs(d.cess) > tol) r.push("cess");
  const bInter = b.igst > tol;
  const tInter = t.igst > tol;
  const bIntra = b.cgst + b.sgst > tol;
  const tIntra = t.cgst + t.sgst > tol;
  if ((bInter && !tInter && tIntra) || (bIntra && !tIntra && tInter)) r.push("tax_head_swap");
  if (d.dateDays !== undefined && Math.abs(d.dateDays) > o.dateToleranceDays) r.push("date");
  return r;
}

function notesFor(b: Doc, t: Doc): { notes: string[]; reasons: Reason[] } {
  const notes: string[] = [];
  const reasons: Reason[] = [];
  if (t.itcavl === "N") {
    reasons.push("itc_not_available_in_2b");
    notes.push(`GSTR-2B marks ITC as not available for this document${t.rsn ? ` (reason code: ${t.rsn})` : ""}.`);
  } else if (t.itcavl === "T") {
    notes.push('GSTR-2B shows ITC flag "T" for this document; check the portal for its meaning.');
  }
  if (t.ims === "R") {
    reasons.push("ims_rejected");
    notes.push("This document is marked Rejected in the Invoice Management System (IMS); ITC would not be available.");
  }
  if (t.rcm && !b.rcm) {
    reasons.push("reverse_charge_in_2b");
    notes.push("GSTR-2B shows this as reverse charge. Under RCM the tax is paid by you and ITC comes through the RCM table of GSTR-3B, not the regular ITC claim.");
  }
  return { notes, reasons };
}

function cost(b: Doc, t: Doc): number {
  return Math.abs(b.taxable - t.taxable) + Math.abs(taxOf(b) - taxOf(t));
}

/** Amounts agree within max(tolerance, 1%) (or exactly tolerance when allowPercent is false). */
function amountsClose(b: Doc, t: Doc, tol: number, allowPercent: boolean): boolean {
  const pct = (x: number) => (allowPercent ? Math.round(Math.abs(x) * 0.01) : 0);
  const okTaxable = Math.abs(b.taxable - t.taxable) <= Math.max(tol, pct(t.taxable));
  const okTax = Math.abs(taxOf(b) - taxOf(t)) <= Math.max(tol, pct(taxOf(t)));
  return okTaxable && okTax;
}

function pushMap<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
}

interface Cand {
  b: Doc;
  t: Doc;
  tier: number;
  c: number;
  reason: Reason;
}

export function reconcile(books: Doc[], gstr2b: Doc[], o: Options): ReconResult {
  const pairs: Pair[] = [];
  const duplicatesInBooks: Doc[] = [];
  const duplicatesIn2b: Doc[] = [];
  const usedB = new Set<Doc>();
  const usedT = new Set<Doc>();

  /** Same financial year, or the two dates are within the date tolerance (e.g. 31-Mar vs 01-Apr). */
  const compat = (b: Doc, t: Doc): boolean =>
    fyCompatible(b.fy, t.fy) || (!!b.dateIso && !!t.dateIso && Math.abs(daysBetween(b.dateIso, t.dateIso)) <= o.dateToleranceDays);

  const makePair = (category: PairCategory, b: Doc, t: Doc, extra: Reason[]): void => {
    const diffs = diffOf(b, t);
    const reasons = [...reasonsFor(b, t, diffs, o)];
    const n = notesFor(b, t);
    pairs.push({ category, books: b, gstr2b: t, diffs, reasons: [...extra, ...reasons, ...n.reasons], notes: n.notes });
    usedB.add(b);
    usedT.add(t);
  };

  const assign = (cands: Cand[], category: PairCategory): void => {
    cands.sort((x, y) => x.tier - y.tier || x.c - y.c);
    for (const { b, t, reason } of cands) {
      if (usedB.has(b) || usedT.has(t)) continue;
      makePair(category, b, t, [reason]);
    }
  };

  // ---------- Pass A: exact key ----------
  const keyOf = (d: Doc) => `${d.gstin}|${d.kind}|${normalizeDocNo(d.docNo)}`;
  const bByKey = new Map<string, Doc[]>();
  const tByKey = new Map<string, Doc[]>();
  books.forEach((b) => pushMap(bByKey, keyOf(b), b));
  gstr2b.forEach((t) => pushMap(tByKey, keyOf(t), t));

  // Equal normalised numbers pair unless separator removal merged different digit groups
  // ("12/3" vs "1/23"); then the amounts have to be close as well.
  const eligible = (b: Doc, t: Doc): boolean =>
    compat(b, t) && (digitRuns(b.docNo) === digitRuns(t.docNo) || amountsClose(b, t, o.tolerancePaise, true));

  for (const [key, bs] of bByKey) {
    const ts = tByKey.get(key);
    if (!ts) continue;
    if (bs.length * ts.length > MAX_GROUP_PRODUCT) {
      throw new ParseError(
        `Too many rows share the same supplier GSTIN and invoice number (${bs.length} in the register, ${ts.length} in GSTR-2B for "${bs[0].docNo}"). Check the files for a repeated or blank invoice number column.`,
      );
    }
    const cands: Array<{ b: Doc; t: Doc; c: number }> = [];
    for (const b of bs) for (const t of ts) if (eligible(b, t)) cands.push({ b, t, c: cost(b, t) });
    cands.sort((x, y) => x.c - y.c);
    for (const { b, t } of cands) {
      if (usedB.has(b) || usedT.has(t)) continue;
      const reasons = reasonsFor(b, t, diffOf(b, t), o);
      makePair(reasons.length === 0 ? "matched" : "mismatch", b, t, []);
    }
    for (const b of bs) {
      if (!usedB.has(b) && ts.some((t) => eligible(b, t))) {
        duplicatesInBooks.push(b);
        usedB.add(b);
      }
    }
    for (const t of ts) {
      if (!usedT.has(t) && bs.some((b) => eligible(b, t))) {
        duplicatesIn2b.push(t);
        usedT.add(t);
      }
    }
  }

  // ---------- Pass B: probable (same GSTIN + kind) ----------
  const idxB = new Map<string, Doc[]>();
  for (const t of gstr2b) {
    if (usedT.has(t)) continue;
    const base = `${t.gstin}|${t.kind}|`;
    const strong = strongDocNo(t.docNo);
    if (strong !== "") pushMap(idxB, `${base}S${strong}`, t);
    if (t.dateIso) pushMap(idxB, `${base}D${t.dateIso}`, t);
    if (t.amendedFromNo) {
      pushMap(idxB, `${base}A${normalizeDocNo(t.amendedFromNo)}`, t);
      const as = strongDocNo(t.amendedFromNo);
      if (as !== "") pushMap(idxB, `${base}AS${as}`, t);
    }
  }
  const candB: Cand[] = [];
  for (const b of books) {
    if (usedB.has(b)) continue;
    const base = `${b.gstin}|${b.kind}|`;
    const bNorm = normalizeDocNo(b.docNo);
    const bStrong = strongDocNo(b.docNo);
    const lookups = [`${base}A${bNorm}`, `${base}S${bStrong}`, ...(bStrong !== "" ? [`${base}AS${bStrong}`] : []), ...(b.dateIso ? [`${base}D${b.dateIso}`] : [])];
    const seen = new Set<Doc>();
    for (const key of lookups) {
      const list = idxB.get(key);
      if (!list) continue;
      for (const t of list.slice(0, MAX_BUCKET_SCAN)) {
        if (usedT.has(t) || seen.has(t)) continue;
        let tier = 0;
        let reason: Reason | null = null;
        if (
          t.amendedFromNo &&
          (normalizeDocNo(t.amendedFromNo) === bNorm || (bStrong !== "" && strongDocNo(t.amendedFromNo) === bStrong))
        ) {
          tier = 1;
          reason = "amended_in_2b";
        } else if (bStrong !== "" && bStrong === strongDocNo(t.docNo) && compat(b, t) && amountsClose(b, t, o.tolerancePaise, true)) {
          tier = 2;
          reason = "invoice_number_format";
        } else if (b.dateIso && b.dateIso === t.dateIso && amountsClose(b, t, o.tolerancePaise, false)) {
          tier = 3;
          reason = "invoice_number_differs";
        }
        if (!reason) continue;
        seen.add(t);
        candB.push({ b, t, tier, c: cost(b, t), reason });
      }
    }
  }
  assign(candB, "probable");

  // ---------- Pass C: same number + amounts, different supplier GSTIN ----------
  const idxC = new Map<string, Doc[]>();
  for (const t of gstr2b) {
    if (usedT.has(t)) continue;
    pushMap(idxC, `${t.kind}|N${normalizeDocNo(t.docNo)}`, t);
    const s = strongDocNo(t.docNo);
    if (s !== "") pushMap(idxC, `${t.kind}|S${s}`, t);
  }
  const candC: Cand[] = [];
  for (const b of books) {
    if (usedB.has(b)) continue;
    const bNorm = normalizeDocNo(b.docNo);
    const bStrong = strongDocNo(b.docNo);
    const lookups = [`${b.kind}|N${bNorm}`, ...(bStrong !== "" ? [`${b.kind}|S${bStrong}`] : [])];
    const seen = new Set<Doc>();
    for (const key of lookups) {
      for (const t of (idxC.get(key) ?? []).slice(0, MAX_BUCKET_SCAN)) {
        if (usedT.has(t) || seen.has(t) || t.gstin === b.gstin || !compat(b, t)) continue;
        const samePan = panOf(t.gstin) === panOf(b.gstin);
        // A different PAN is a weaker signal: require exact-tolerance amounts and agreeing dates
        const ok = samePan
          ? amountsClose(b, t, o.tolerancePaise, true)
          : amountsClose(b, t, o.tolerancePaise, false) &&
            (!b.dateIso || !t.dateIso || Math.abs(daysBetween(b.dateIso, t.dateIso)) <= o.dateToleranceDays);
        if (!ok) continue;
        seen.add(t);
        candC.push({ b, t, tier: samePan ? 0 : 1, c: cost(b, t), reason: samePan ? "same_pan_other_gstin" : "gstin_differs" });
      }
    }
  }
  assign(candC, "gstin_mismatch");

  // ---------- leftovers ----------
  const missingIn2b: Doc[] = [];
  const rcmInBooks: Doc[] = [];
  for (const b of books) {
    if (usedB.has(b)) continue;
    (b.rcm ? rcmInBooks : missingIn2b).push(b);
  }
  const missingInBooks: Doc[] = [];
  const rcmIn2b: Doc[] = [];
  for (const t of gstr2b) {
    if (usedT.has(t)) continue;
    (t.rcm ? rcmIn2b : missingInBooks).push(t);
  }

  return { pairs, missingIn2b, missingInBooks, duplicatesInBooks, duplicatesIn2b, rcmIn2b, rcmInBooks };
}
