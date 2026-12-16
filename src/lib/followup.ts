/**
 * Supplier follow-up: turns reconciliation results into one action list and one ready-to-send
 * message per supplier. Nothing is sent anywhere; the user copies the draft.
 */

import { rupees } from "./money.js";
import { totalOf } from "./itc.js";
import { fmtDoc, reasonText, type BuildInput } from "./report.js";
import { taxOf, type Doc } from "./types.js";

export type IssueType = "not_in_gstr2b" | "tax_higher_in_books" | "amounts_differ" | "itc_not_available";

interface Issue {
  type: IssueType;
  doc: Doc;
  atRisk: number; // paise
  ask: string;
  detail?: string;
}

const inr = (paise: number) => "Rs " + rupees(paise).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function dmy(iso?: string): string {
  if (!iso) return "date not recorded";
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

function periodLabel(rtnprd?: string): string | undefined {
  if (!rtnprd || !/^\d{6}$/.test(rtnprd)) return undefined;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const m = parseInt(rtnprd.slice(0, 2), 10);
  return m >= 1 && m <= 12 ? `${months[m - 1]} ${rtnprd.slice(2)}` : undefined;
}

const docKey = (d: Doc) => `${d.src}|${d.ref}|${d.gstin}|${d.docNo}`;

function describeDoc(d: Doc): string {
  const kind = d.kind === "CN" ? "credit note" : d.kind === "DN" ? "debit note" : "invoice";
  return `${kind} ${d.docNo} dated ${dmy(d.dateIso)}, taxable value ${inr(d.taxable)}, tax ${inr(taxOf(d))}`;
}

export function buildFollowup(x: BuildInput, maxSuppliers: number, maxDocsPerMessage = 15) {
  const { res, itc } = x;
  const bySupplier = new Map<string, { gstin: string; name?: string; issues: Issue[] }>();
  const add = (d: Doc, issue: Issue) => {
    let s = bySupplier.get(d.gstin);
    if (!s) {
      s = { gstin: d.gstin, name: d.name, issues: [] };
      bySupplier.set(d.gstin, s);
    }
    if (!s.name && d.name) s.name = d.name;
    s.issues.push(issue);
  };

  const seen = new Set<string>();
  for (const it of itc.items) {
    seen.add(docKey(it.books));
    if (it.type === "missing_in_2b") {
      add(it.books, { type: "not_in_gstr2b", doc: it.books, atRisk: totalOf(it.atRisk), ask: "Please file or amend your GSTR-1 / IFF so this document appears in our GSTR-2B." });
    } else if (it.type === "excess_over_2b" && it.gstr2b) {
      add(it.books, {
        type: "tax_higher_in_books",
        doc: it.books,
        atRisk: totalOf(it.atRisk),
        ask: `Your GSTR-1 shows tax of ${inr(taxOf(it.gstr2b))}; our records show ${inr(taxOf(it.books))}. Please confirm the correct invoice amount and amend whichever is wrong.`,
      });
    } else if (it.type === "itc_unavailable_per_2b") {
      add(it.books, {
        type: "itc_not_available",
        doc: it.books,
        atRisk: totalOf(it.atRisk),
        ask: "GSTR-2B shows ITC as not available for this document. Please confirm the details reported in your GSTR-1 (for example place of supply or filing status).",
        detail: it.note,
      });
    }
    // duplicate_in_books is an internal fix, handled below
  }
  // mismatches that are not already in the risk list (for example taxable value differs, or books tax is lower)
  for (const p of res.pairs) {
    if (p.category !== "mismatch" || seen.has(docKey(p.books))) continue;
    if (p.books.kind === "CN") continue;
    const why = p.reasons.filter((r) => r !== "date").map((r) => reasonText(r, p.diffs.dateDays));
    if (why.length === 0) continue;
    add(p.books, {
      type: "amounts_differ",
      doc: p.books,
      atRisk: 0,
      ask: `Our books and your GSTR-1 disagree (${why.join("; ")}). Please confirm the correct invoice and amend whichever is wrong.`,
    });
  }

  const ranked = [...bySupplier.values()]
    .map((s) => ({ ...s, risk: s.issues.reduce((a, i) => a + i.atRisk, 0) }))
    .sort((a, b) => b.risk - a.risk || b.issues.length - a.issues.length);

  const period = periodLabel(x.meta.returnPeriod);
  const ourGstin = x.meta.recipientGstin;

  const suppliers = ranked.slice(0, maxSuppliers).map((s) => {
    const shown = s.issues.slice(0, maxDocsPerMessage);
    const lines = shown.map((i, n) => `${n + 1}. ${describeDoc(i.doc)}.\n   ${i.ask}`);
    const more = s.issues.length - shown.length;
    const who = s.name ?? s.gstin;
    const message =
      `Subject: GST reconciliation${period ? ` for ${period}` : ""}: please check ${s.issues.length} document(s)\n\n` +
      `Dear ${who} team,\n\n` +
      `While reconciling our purchases${period ? ` for ${period}` : ""} with GSTR-2B${ourGstin ? ` (our GSTIN ${ourGstin})` : ""}, we found the following documents from you ` +
      `(your GSTIN ${s.gstin}) that do not match what you have reported:\n\n` +
      lines.join("\n") +
      (more > 0 ? `\n\n...and ${more} more; we can send the full list.` : "") +
      `\n\nWe can claim input tax credit only on documents that appear in our GSTR-2B, so a quick correction would help us. ` +
      `Please reply with the filing reference or corrected details.\n\nThank you,\n[Your name]\n[Your company]`;
    return {
      supplier_gstin: s.gstin,
      supplier: s.name,
      documents: s.issues.length,
      itc_at_risk: rupees(s.risk),
      issues: s.issues.map((i) => ({
        type: i.type,
        document: fmtDoc(i.doc),
        itc_at_risk: rupees(i.atRisk),
        ask_supplier: i.ask,
        ...(i.detail ? { detail: i.detail } : {}),
      })),
      draft_message: message,
    };
  });

  const internal: Array<{ type: string; count: number; what_to_do: string }> = [];
  const g = res.pairs.filter((p) => p.category === "gstin_mismatch").length;
  const pr = res.pairs.filter((p) => p.category === "probable").length;
  if (g) internal.push({ type: "gstin_mismatch", count: g, what_to_do: "Same invoice appears under a different supplier GSTIN. Check the GSTIN in your books (probable typo) before contacting anyone." });
  if (pr) internal.push({ type: "probable_match", count: pr, what_to_do: "Invoice number is written differently in your books. Correct the number in your books; no need to contact the supplier." });
  if (res.duplicatesInBooks.length) internal.push({ type: "possible_duplicate_in_books", count: res.duplicatesInBooks.length, what_to_do: "Same supplier invoice is booked more than once. Remove the duplicate before claiming ITC." });
  if (itc.needsReview.length) internal.push({ type: "needs_review", count: itc.needsReview.length, what_to_do: "Uncertain pairings. Confirm them with itc_at_risk before contacting suppliers." });
  if (res.missingInBooks.length) internal.push({ type: "in_gstr2b_not_in_books", count: res.missingInBooks.length, what_to_do: "Documents the supplier reported against your GSTIN that you have not booked. Check if they are genuine purchases (record them) or not yours (tell the supplier)." });

  const totalRisk = ranked.reduce((a, s) => a + s.risk, 0);
  return {
    headline:
      ranked.length === 0
        ? "No supplier needs a follow-up: nothing in your books is missing from or different in GSTR-2B."
        : `${ranked.length} supplier(s) to contact about ${ranked.reduce((a, s) => a + s.issues.length, 0)} document(s); ITC at risk with them: ${inr(totalRisk)}. Draft messages are ready below (nothing has been sent).`,
    suppliers_total: ranked.length,
    suppliers_shown: suppliers.length,
    truncated: ranked.length > suppliers.length,
    suppliers,
    fix_internally_first: internal,
    warnings: x.warnings,
    note: "Drafts only. Review before sending: the amounts come from the files you supplied. Not tax or legal advice.",
  };
}
