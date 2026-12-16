import { describe, expect, it } from "vitest";
import { parseBooks } from "../src/lib/books.js";
import { parseGstr2b } from "../src/lib/gstr2b.js";
import { computeItcReport, totalOf } from "../src/lib/itc.js";
import { reconcile, type Options } from "../src/lib/reconcile.js";
import { sampleGstr2b, samplePurchaseRegisterCsv, SAMPLE_EXPECTED, SAMPLE_GSTINS as G } from "../src/sample.js";
import { checkGstins, getSampleData, itcAtRisk, reconcileGstr2b } from "../src/tools.js";

const O: Options = { tolerancePaise: 100, dateToleranceDays: 3 };

function run(booksCsv: string, gstr2b: unknown) {
  const b = parseBooks(booksCsv);
  const t = parseGstr2b(gstr2b);
  const res = reconcile(b.docs, t.docs, O);
  return { res, itc: computeItcReport(res, O) };
}

const mk = (invs: unknown[], notes: unknown[] = []) => ({
  data: { docdata: { b2b: [{ ctin: G.KALYAN, trdnm: "K", inv: invs }], ...(notes.length ? { cdnr: [{ ctin: G.KALYAN, nt: notes }] } : {}) } },
});
const H = "GSTIN,Invoice No,Invoice Date,Taxable Value,IGST,CGST,SGST,Type";

describe("sample scenario (every category once)", () => {
  const out = reconcileGstr2b({ gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() });
  const s = out.summary;

  it("produces the expected counts", () => {
    expect(s.purchase_register_rows).toBe(SAMPLE_EXPECTED.purchase_register_rows);
    expect(s.gstr2b_documents).toBe(SAMPLE_EXPECTED.gstr2b_documents);
    expect(s.matched.count).toBe(SAMPLE_EXPECTED.matched);
    expect(s.matched_with_difference.count).toBe(SAMPLE_EXPECTED.matched_with_difference);
    expect(s.probable_match.count).toBe(SAMPLE_EXPECTED.probable_match);
    expect(s.gstin_mismatch.count).toBe(SAMPLE_EXPECTED.gstin_mismatch);
    expect(s.in_books_not_in_2b.count).toBe(SAMPLE_EXPECTED.in_books_not_in_2b);
    expect(s.in_2b_not_in_books.count).toBe(SAMPLE_EXPECTED.in_2b_not_in_books);
    expect(s.possible_duplicates_in_books.count).toBe(SAMPLE_EXPECTED.possible_duplicates_in_books);
    expect(s.reverse_charge_in_2b_not_in_books.count).toBe(SAMPLE_EXPECTED.reverse_charge_in_2b_not_in_books);
  });

  it("every row on both sides lands in exactly one bucket", () => {
    const booksSide = s.matched.count + s.matched_with_difference.count + s.probable_match.count + s.gstin_mismatch.count +
      s.in_books_not_in_2b.count + s.possible_duplicates_in_books.count + s.reverse_charge_in_books_not_in_2b.count;
    const twoBSide = s.matched.count + s.matched_with_difference.count + s.probable_match.count + s.gstin_mismatch.count +
      s.in_2b_not_in_books.count + s.possible_duplicates_in_2b.count + s.reverse_charge_in_2b_not_in_books.count;
    expect(booksSide).toBe(s.purchase_register_rows);
    expect(twoBSide).toBe(s.gstr2b_documents);
  });

  it("explains the amount mismatch (Rs 180 IGST) and the old items[] layout parsed correctly", () => {
    const row = out.matched_with_difference.rows[0];
    expect(row.books.document_no).toBe("ST/889");
    expect(row.reasons).toEqual(["IGST differs"]);
    expect(row.difference_books_minus_2b.igst).toBe(180);
    expect(row.gstr2b.igst).toBe(35820);
  });

  it("flags probable match by number format and GSTIN problems", () => {
    expect(out.probable_matches.rows[0].reasons[0]).toMatch(/written differently/);
    const reasons = out.gstin_mismatches.rows.flatMap((r) => r.reasons).join(" | ");
    expect(reasons).toMatch(/same PAN/i);
    expect(out.warnings.join(" ")).toMatch(/fail the format\/checksum test/);
  });

  it("computes ITC at risk exactly", () => {
    expect(s.itc_at_risk.total).toBe(SAMPLE_EXPECTED.itc_at_risk_total_rupees);
    const r = itcAtRisk({ gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() });
    expect(r.itc_at_risk_total.total).toBe(12780);
    expect(r.itc_at_risk_total.igst).toBe(7200 + 180 + 1800);
    expect(r.itc_at_risk_total.cgst).toBe(1800);
    expect(r.itc_at_risk_total.sgst).toBe(1800);
    const types = r.documents.rows.map((d) => d.type).sort();
    expect(types).toEqual(["duplicate_in_books", "excess_over_2b", "itc_unavailable_per_2b", "missing_in_2b"]);
    expect(r.credit_notes_in_2b_not_in_books.totals.total).toBe(900);
    expect(r.in_2b_not_in_books_itc_possibly_unclaimed.totals.total).toBe(5400);
    expect(r.by_supplier.rows[0].itc_at_risk.total).toBe(7200); // Delhi supplier is the biggest
  });

  it("the sample data returned by get_sample_data round-trips through the tool", () => {
    const sd = getSampleData();
    const again = reconcileGstr2b({ gstr2b: JSON.stringify(sd.gstr2b), purchase_register: sd.purchase_register_csv });
    expect(again.summary.matched.count).toBe(SAMPLE_EXPECTED.matched);
  });
});

describe("matching rules", () => {
  it("exact match within tolerance, flagged once outside it", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    expect(run(`${H}\n${G.KALYAN},A1,08-11-2024,1000.50,180.50,0,0,`, t).res.pairs[0].category).toBe("matched");
    const m = run(`${H}\n${G.KALYAN},A1,08-11-2024,1000,182,0,0,`, t).res.pairs[0];
    expect(m.category).toBe("mismatch");
    expect(m.reasons).toContain("igst");
  });

  it("case, separators and leading zeros do not break an exact match", () => {
    const t = mk([{ inum: "INV/0045", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const r = run(`${H}\n${G.KALYAN},inv-45,08-11-2024,1000,180,0,0,`, t);
    expect(r.res.pairs[0].category).toBe("matched");
  });

  it("IGST vs CGST+SGST is reported as a tax-head swap", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const p = run(`${H}\n${G.KALYAN},A1,08-11-2024,1000,0,90,90,`, t).res.pairs[0];
    expect(p.category).toBe("mismatch");
    expect(p.reasons).toContain("tax_head_swap");
  });

  it("date difference beyond tolerance is a mismatch; within tolerance is fine", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    expect(run(`${H}\n${G.KALYAN},A1,10-11-2024,1000,180,0,0,`, t).res.pairs[0].category).toBe("matched");
    const far = run(`${H}\n${G.KALYAN},A1,20-11-2024,1000,180,0,0,`, t).res.pairs[0];
    expect(far.category).toBe("mismatch");
    expect(far.reasons).toContain("date");
  });

  it("same number in different financial years are different invoices, not a match or duplicate", () => {
    const t = mk([{ inum: "7", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const r = run(`${H}\n${G.KALYAN},7,08-11-2025,1000,180,0,0,`, t);
    expect(r.res.pairs).toHaveLength(0);
    expect(r.res.missingIn2b).toHaveLength(1);
    expect(r.res.missingInBooks).toHaveLength(1);
    expect(r.res.duplicatesInBooks).toHaveLength(0);
  });

  it("missing date on one side still matches by key", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    expect(run("GSTIN,Invoice No,Taxable Value,IGST\n" + `${G.KALYAN},A1,1000,180`, t).res.pairs[0].category).toBe("matched");
  });

  it("credit notes never match invoices of the same number, and credit-note match works", () => {
    const t = mk([{ inum: "5", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const r = run(`${H}\n${G.KALYAN},5,08-11-2024,1000,180,0,0,Credit Note`, t);
    expect(r.res.pairs).toHaveLength(0);
    expect(r.res.missingIn2b).toHaveLength(1);
    const nt = mk([], [{ ntnum: "5", typ: "C", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const ok = run(`${H}\n${G.KALYAN},5,08-11-2024,-1000,-180,0,0,`, nt);
    expect(ok.res.pairs[0].category).toBe("matched");
    expect(ok.res.pairs[0].books.kind).toBe("CN");
  });

  it("greedy pairing picks the closest amounts when the same number repeats", () => {
    const t = mk([{ inum: "9", dt: "08-11-2024", txval: 1000, igst: 180 }, { inum: "9", dt: "08-11-2024", txval: 5000, igst: 900 }]);
    const r = run(`${H}\n${G.KALYAN},9,08-11-2024,5000,900,0,0,\n${G.KALYAN},9,08-11-2024,1000,180,0,0,`, t);
    expect(r.res.pairs.every((p) => p.category === "matched")).toBe(true);
  });

  it("probable match when the number differs but supplier, date and amounts agree", () => {
    const t = mk([{ inum: "XYZ", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const p = run(`${H}\n${G.KALYAN},ABC,08-11-2024,1000,180,0,0,`, t).res.pairs[0];
    expect(p.category).toBe("probable");
    expect(p.reasons).toContain("invoice_number_differs");
  });

  it("does not pair different invoices that merely look alike (amounts far apart)", () => {
    const t = mk([{ inum: "INV/45/24-25", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const r = run(`${H}\n${G.KALYAN},INV-0045,08-12-2024,9000,1620,0,0,`, t);
    expect(r.res.pairs).toHaveLength(0);
  });

  it("amendment in 2B (b2ba) is linked to the original number in the books", () => {
    const t = { data: { docdata: { b2ba: [{ ctin: G.KALYAN, inv: [{ oinum: "OLD1", oidt: "01-10-2024", inum: "NEW1", dt: "01-10-2024", txval: 1100, igst: 198 }] }] } } };
    const p = run(`${H}\n${G.KALYAN},OLD1,01-10-2024,1000,180,0,0,`, t).res.pairs[0];
    expect(p.category).toBe("probable");
    expect(p.reasons).toContain("amended_in_2b");
    expect(p.reasons).toContain("taxable_value");
  });

  it("different supplier GSTIN with same number and amounts is a GSTIN mismatch, never auto-matched silently", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const other = "07AABCD4444M1ZM";
    const p = run(`${H}\n${other},A1,08-11-2024,1000,180,0,0,`, t).res.pairs[0];
    expect(p.category).toBe("gstin_mismatch");
    expect(p.reasons).toContain("gstin_differs");
  });

  it("reverse-charge rows are separated, not counted as missing in books", () => {
    const t = mk([{ inum: "R1", dt: "08-11-2024", txval: 1000, igst: 180, rev: "Y" }]);
    const r = run(`${H}\n${G.KALYAN},Z9,08-11-2024,5000,900,0,0,`, t);
    expect(r.res.rcmIn2b).toHaveLength(1);
    expect(r.res.missingInBooks).toHaveLength(0);
  });

  it("ITC flagged 'N' in 2B counts as at risk even though the document matches", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180, itcavl: "N", rsn: "P" }]);
    const r = run(`${H}\n${G.KALYAN},A1,08-11-2024,1000,180,0,0,`, t);
    expect(r.res.pairs[0].category).toBe("matched");
    expect(r.itc.items[0].type).toBe("itc_unavailable_per_2b");
    expect(totalOf(r.itc.totals)).toBe(18000);
    expect(r.res.pairs[0].notes.join(" ")).toMatch(/reason code: P/);
  });

  it("books credit notes missing from 2B do not create ITC risk", () => {
    const t = mk([{ inum: "A1", dt: "08-11-2024", txval: 1000, igst: 180 }]);
    const r = run(`${H}\n${G.KALYAN},A1,08-11-2024,1000,180,0,0,\n${G.KALYAN},C9,09-11-2024,100,18,0,0,Credit Note`, t);
    expect(r.itc.items).toHaveLength(0);
  });

  it("empty GSTR-2B: everything is in books but not in 2B", () => {
    const r = run(`${H}\n${G.KALYAN},A1,08-11-2024,1000,180,0,0,`, { data: { docdata: { b2b: [] } } });
    expect(r.res.missingIn2b).toHaveLength(1);
    expect(totalOf(r.itc.totals)).toBe(18000);
  });
});

describe("tool-level validation", () => {
  const ok = { gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() };
  it("rejects out-of-range options with clear messages", () => {
    expect(() => reconcileGstr2b({ ...ok, tolerance_rupees: -1 })).toThrow(/tolerance_rupees/);
    expect(() => reconcileGstr2b({ ...ok, tolerance_rupees: 1000 })).toThrow(/tolerance_rupees/);
    expect(() => reconcileGstr2b({ ...ok, date_tolerance_days: 9999 })).toThrow(/date_tolerance_days/);
  });
  it("caps listed rows but keeps full counts", () => {
    const r = reconcileGstr2b({ ...ok, max_rows: 1 });
    expect(r.in_2b_not_in_books.total).toBe(2);
    expect(r.in_2b_not_in_books.shown).toBe(1);
    expect(r.in_2b_not_in_books.truncated).toBe(true);
  });
  it("include_matched lists matched pairs", () => {
    const r = reconcileGstr2b({ ...ok, include_matched: true }) as unknown as { matched: { total: number } };
    expect(r.matched.total).toBe(SAMPLE_EXPECTED.matched);
  });
  it("rejects oversize input", () => {
    expect(() => reconcileGstr2b({ gstr2b: "x".repeat(8_000_001), purchase_register: "a" })).toThrow(/larger than/);
  });
  it("check_gstin handles lists and strings", () => {
    const r = checkGstins(`${G.KALYAN}, ${G.PUNE_TYPO}`);
    expect(r.results.map((x) => x.valid)).toEqual([true, false]);
    expect(() => checkGstins([])).toThrow();
    expect(() => checkGstins(Array(201).fill(G.KALYAN))).toThrow(/200/);
  });
  it("handles a large register quickly", () => {
    const rows = ["GSTIN,Invoice No,Invoice Date,Taxable Value,IGST"];
    const invs = [];
    for (let i = 1; i <= 20000; i++) {
      rows.push(`${G.KALYAN},INV${i},08-11-2024,${1000 + i},${(1000 + i) * 0.18}`);
      if (i % 2 === 0) invs.push({ inum: `INV${i}`, dt: "08-11-2024", txval: 1000 + i, igst: Math.round((1000 + i) * 18) / 100 });
    }
    const t0 = Date.now();
    const r = reconcileGstr2b({ gstr2b: mk(invs), purchase_register: rows.join("\n") });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.summary.matched.count).toBe(10000);
    expect(r.summary.in_books_not_in_2b.count).toBe(10000);
  });
});
