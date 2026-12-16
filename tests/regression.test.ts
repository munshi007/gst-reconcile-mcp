/** One test per issue found in the independent review (see reviewer findings 1-17). */
import { describe, expect, it } from "vitest";
import { parseBooks } from "../src/lib/books.js";
import { parseDate } from "../src/lib/dates.js";
import { parseGstr2b } from "../src/lib/gstr2b.js";
import { ParseError, parseMoney } from "../src/lib/money.js";
import { SAMPLE_GSTINS as G } from "../src/sample.js";
import { itcAtRisk, reconcileGstr2b } from "../src/tools.js";

const mk = (invs: unknown[], notes: unknown[] = [], ctin = G.KALYAN) => ({
  data: { rtnprd: "042025", docdata: { b2b: [{ ctin, inv: invs }], ...(notes.length ? { cdnr: [{ ctin, nt: notes }] } : {}) } },
});
const H = "GSTIN,Invoice No,Invoice Date,Taxable Value,IGST,CGST,SGST,Type";
const run = (csv: string, t: unknown, extra: object = {}) => reconcileGstr2b({ gstr2b: t, purchase_register: csv, ...extra });
const risk = (csv: string, t: unknown) => itcAtRisk({ gstr2b: t, purchase_register: csv });

describe("#1 performance on concentrated suppliers", () => {
  it("10,000 books vs 10,000 unmatched 2B rows for ONE supplier finishes quickly", () => {
    const rows = [H];
    const invs: unknown[] = [];
    for (let i = 0; i < 10000; i++) {
      rows.push(`${G.KALYAN},B${i},${String(1 + (i % 28)).padStart(2, "0")}-04-2025,${1000 + i},${(1000 + i) * 0.18},0,0,`);
      invs.push({ inum: `T${i}`, dt: `${String(1 + ((i + 7) % 28)).padStart(2, "0")}-05-2025`, txval: 900000 + i * 3, igst: (900000 + i * 3) * 0.18 });
    }
    const t0 = Date.now();
    const r = run(rows.join("\n"), mk(invs));
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(r.summary.in_books_not_in_2b.count).toBe(10000);
    expect(r.summary.in_2b_not_in_books.count).toBe(10000);
  });

  it("same supplier + same invoice number repeated thousands of times is rejected, not exploded", () => {
    const rows = [H];
    const invs: unknown[] = [];
    for (let i = 0; i < 1000; i++) {
      rows.push(`${G.KALYAN},1,01-04-2025,${100 + i},0,0,0,`.replace(",0,0,0,", ",18,0,0,"));
      invs.push({ inum: "1", dt: "01-04-2025", txval: 100 + i, igst: 18 });
    }
    expect(() => run(rows.join("\n"), mk(invs))).toThrow(/Too many rows share the same supplier/);
  });

  it("caps the number of 2B documents", () => {
    const invs = Array.from({ length: 100001 }, (_, i) => ({ inum: `${i}`, dt: "01-04-2025", txval: 1, igst: 0.18 }));
    expect(() => parseGstr2b(mk(invs))).toThrow(/limit/);
  });
});

describe("#2 ReDoS", () => {
  it("long hostile cells are rejected in milliseconds", () => {
    const t0 = Date.now();
    expect(parseDate("a" + " ".repeat(200000) + "b")).toBeNull();
    expect(parseDate("T".repeat(200000) + "x")).toBeNull();
    expect(() => parseMoney("1".repeat(200000) + "x")).toThrow(ParseError);
    let msg = "";
    try {
      parseMoney("1".repeat(200000) + "x");
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg.length).toBeLessThan(120); // the cell is not echoed in full
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe("#3 weak pairings are surfaced, not silently trusted", () => {
  const t = mk([{ inum: "1", dt: "01-04-2025", txval: 10000, igst: 1800 }], [], "07AABCD4444M1ZM");
  const csv = `${H}\n${G.KALYAN},1,01-04-2025,10000,1800,0,0,`;
  it("unrelated supplier (different PAN) with the same number and amounts goes to needs_review", () => {
    const r = risk(csv, t);
    expect(r.needs_review_not_in_total.total).toBe(1);
    expect(r.needs_review_not_in_total.rows[0].why).toMatch(/PAN differs/);
    expect(r.itc_at_risk_total.total).toBe(0);
  });
  it("number-differs pairing (same date and amounts) goes to needs_review", () => {
    const r = risk(`${H}\n${G.KALYAN},A1,01-04-2025,1000,180,0,0,`, mk([{ inum: "Z9", dt: "01-04-2025", txval: 1000, igst: 180 }]));
    expect(r.needs_review_not_in_total.total).toBe(1);
  });
  it("different PAN with a different date is NOT paired at all", () => {
    const far = mk([{ inum: "1", dt: "20-04-2025", txval: 10000, igst: 1800 }], [], "07AABCD4444M1ZM");
    const r = run(csv, far);
    expect(r.summary.gstin_mismatch.count).toBe(0);
    expect(r.summary.in_books_not_in_2b.count).toBe(1);
  });
});

describe("#4 invoice-number collisions", () => {
  it('"12/3" and "1/23" are different invoices when amounts differ', () => {
    const r = run(`${H}\n${G.KALYAN},12/3,01-04-2025,500,90,0,0,`, mk([{ inum: "1/23", dt: "01-04-2025", txval: 9000, igst: 1620 }]));
    expect(r.summary.matched.count + r.summary.matched_with_difference.count).toBe(0);
    expect(r.summary.in_books_not_in_2b.count).toBe(1);
    expect(r.summary.in_2b_not_in_books.count).toBe(1);
  });
  it("but INV/45 vs INV-45 with a keying typo in the amount is still one invoice with a difference", () => {
    const r = run(`${H}\n${G.KALYAN},INV/45,01-04-2025,1000,200,0,0,`, mk([{ inum: "INV-45", dt: "01-04-2025", txval: 1000, igst: 180 }]));
    expect(r.summary.matched_with_difference.count).toBe(1);
  });
});

describe("#5 financial-year boundary", () => {
  it("31-Mar books vs 01-Apr 2B pairs within the date tolerance", () => {
    const r = run(`${H}\n${G.KALYAN},77,31-03-2025,1000,180,0,0,`, mk([{ inum: "77", dt: "01-04-2025", txval: 1000, igst: 180 }]));
    expect(r.summary.matched.count).toBe(1);
  });
  it("a year apart is still two different invoices", () => {
    const r = run(`${H}\n${G.KALYAN},77,31-03-2024,1000,180,0,0,`, mk([{ inum: "77", dt: "01-04-2025", txval: 1000, igst: 180 }]));
    expect(r.summary.matched.count).toBe(0);
    expect(r.summary.in_books_not_in_2b.count).toBe(1);
  });
});

describe("#6 date column choice", () => {
  it("prefers the supplier invoice date over the voucher date and says so", () => {
    const csv = "GSTIN,Invoice No,Date,Supplier Invoice Date,Taxable Value,IGST\n" + `${G.KALYAN},5,02-04-2025,28-03-2025,1000,180`;
    const b = parseBooks(csv);
    expect(b.docs[0].dateIso).toBe("2025-03-28");
    expect(b.warnings.join(" ")).toMatch(/Using "Supplier Invoice Date"/);
  });
});

describe("#7 document types", () => {
  it('"Credit Purchase" is an invoice, "Vendor Credit" / "Purchase Return" are credit notes', () => {
    const r = parseBooks("GSTIN,Invoice No,Taxable Value,IGST,Type\n" + [`${G.KALYAN},1,100,18,Credit Purchase`, `${G.KALYAN},2,100,18,Vendor Credit`, `${G.KALYAN},3,100,18,Purchase Return`].join("\n"));
    expect(r.docs.map((d) => d.kind)).toEqual(["INV", "CN", "CN"]);
  });
  it("warns when the register has no credit notes but GSTR-2B does (Tally 'Debit Note' vouchers)", () => {
    const t = mk([], [{ ntnum: "C1", typ: "C", dt: "01-04-2025", txval: 1000, igst: 180 }]);
    const out = run(`${H}\n${G.KALYAN},X,01-04-2025,1000,180,0,0,Debit Note`, t);
    expect(out.warnings.join(" ")).toMatch(/Debit Note/);
  });
});

describe("#8 split files given as JSON strings", () => {
  it("parses string elements and warns about unusable files", () => {
    const a = mk([{ inum: "1", dt: "01-04-2025", txval: 100, igst: 18 }]);
    const b = mk([{ inum: "2", dt: "01-04-2025", txval: 100, igst: 18 }]);
    const r = parseGstr2b([a, JSON.stringify(b)]);
    expect(r.docs).toHaveLength(2);
    const w = parseGstr2b([a, { nothing: true }]);
    expect(w.warnings.join(" ")).toMatch(/file 2 of 2/);
    expect(() => parseGstr2b([a, "{broken"])).toThrow(/file 2 of 2/);
    const diffPeriod = parseGstr2b([a, { data: { rtnprd: "052025", docdata: { b2b: [] } } }]);
    expect(diffPeriod.warnings.join(" ")).toMatch(/different return periods/);
  });
});

describe("#9 tax head swap", () => {
  it("same total tax under a different head is not lost ITC", () => {
    const t = mk([{ inum: "9", dt: "01-04-2025", txval: 1000, cgst: 90, sgst: 90 }]);
    const r = risk(`${H}\n${G.KALYAN},9,01-04-2025,1000,180,0,0,`, t);
    expect(r.itc_at_risk_total.total).toBe(0);
    expect(r.needs_review_not_in_total.total).toBe(1);
    expect(r.needs_review_not_in_total.rows[0].why).toMatch(/different head/);
  });
  it("a swap plus a higher total counts only the excess", () => {
    const t = mk([{ inum: "9", dt: "01-04-2025", txval: 1000, cgst: 90, sgst: 90 }]);
    const r = risk(`${H}\n${G.KALYAN},9,01-04-2025,1000,230,0,0,`, t);
    expect(r.itc_at_risk_total.total).toBe(50);
  });
});

describe("#10 header aliases from real accounting exports", () => {
  it("reads Zoho and Tally style headers", () => {
    const zoho = parseBooks("GST Identification Number (GSTIN),Bill#,Bill Date,Taxable Amt,IGST Amount\n" + `${G.KALYAN},B-1,01-04-2025,"1,000.00",180`);
    expect(zoho.docs[0]).toMatchObject({ gstin: G.KALYAN, docNo: "B-1", taxable: 100000, igst: 18000 });
    const tally = parseBooks("Party GSTIN/UIN,Supplier Invoice No.,Supplier Invoice Date,Taxable Value,Integrated Tax\n" + `${G.KALYAN},T-1,01-04-2025,1000,180`);
    expect(tally.docs[0]).toMatchObject({ gstin: G.KALYAN, docNo: "T-1", igst: 18000 });
  });
});

describe("#11 and #12 ITC report hygiene", () => {
  it("credit notes with ITC not available are not listed as needing reversal", () => {
    const t = mk([], [{ ntnum: "C1", typ: "C", dt: "01-04-2025", txval: 1000, igst: 180, itcavl: "N" }]);
    const r = risk(`${H}\n${G.KALYAN},Z,01-04-2025,5000,900,0,0,`, t);
    expect(r.credit_notes_in_2b_not_in_books.total).toBe(0);
  });
  it("zero-tax documents are not listed as ITC at risk", () => {
    const r = risk(`${H}\n${G.KALYAN},Z,01-04-2025,5000,0,0,0,`, mk([]));
    expect(r.documents.total).toBe(0);
    expect(r.headline).toMatch(/Rs 0\.00 across 0/);
  });
});

describe("#13 order independence of probable matching", () => {
  it("the better candidate wins regardless of row order", () => {
    const t = mk([{ inum: "45", dt: "01-04-2025", txval: 1000, igst: 180 }]);
    for (const rows of [["X-46", "INV-45"], ["INV-45", "X-46"]]) {
      const csv = [H, ...rows.map((n) => `${G.KALYAN},${n},01-04-2025,1000,180,0,0,`)].join("\n");
      const out = run(csv, t);
      expect(out.probable_matches.rows[0].books.document_no).toBe("INV-45");
      expect(out.in_books_not_in_2b.rows[0].document_no).toBe("X-46");
    }
  });
});

describe("#14 to #17 robustness", () => {
  it("surfaces why every row was skipped", () => {
    expect(() => parseBooks("GSTIN,Invoice No,Taxable Value,IGST\n" + `${G.KALYAN},1,"1,000.00-",18`)).toThrow(/First problems: Row 1 skipped/);
  });
  it("a null row in an array-of-arrays register does not crash", () => {
    const r = parseBooks([["Supplier GSTIN", "Invoice No", "Taxable Value", "IGST"], null as unknown as unknown[], [G.KALYAN, "1", 100, 18]]);
    expect(r.docs).toHaveLength(1);
  });
  it("very deep JSON is rejected cleanly", () => {
    let deep: unknown = {};
    for (let i = 0; i < 100; i++) deep = { data: deep, x: [deep] };
    expect(() => parseGstr2b(deep)).toThrow(ParseError);
    let arr: unknown = [];
    for (let i = 0; i < 150000; i++) arr = [arr];
    expect(() => parseGstr2b(arr)).toThrow(); // any clean error, never a hang
  });
  it("a __proto__ key neither pollutes nor hides the real sections", () => {
    const raw = '{"data":{"docdata":{"__proto__":{"polluted":1},"b2b":[{"ctin":"' + G.KALYAN + '","inv":[{"inum":"1","dt":"01-04-2025","txval":100,"igst":18}]}]}}}';
    const r = parseGstr2b(raw);
    expect(r.docs).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("reverse charge shown in 2B but not flagged in books", () => {
  it("is noted and kept out of the at-risk total", () => {
    const t = mk([{ inum: "R1", dt: "01-04-2025", txval: 1000, igst: 180, rev: "Y" }]);
    const csv = `${H}\n${G.KALYAN},R1,01-04-2025,1000,500,0,0,`;
    const r = itcAtRisk({ gstr2b: t, purchase_register: csv });
    expect(r.itc_at_risk_total.total).toBe(0);
    const rec = run(csv, t, { include_matched: true }) as unknown as { matched_with_difference: { rows: Array<{ reasons: string[] }> } };
    expect(rec.matched_with_difference.rows[0].reasons.join(" ")).toMatch(/reverse charge/i);
  });
});

describe("layouts seen in public sample files (fixtures written to mimic them)", () => {
  const G1 = G.KALYAN;
  it("wrapper-less file: gstin/rtnprd/docdata at the top level", () => {
    const r = parseGstr2b({ gstin: G.RECIPIENT, rtnprd: "072026", version: "1.0", docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", dt: "01-07-2026", txval: 100, igst: 18 }] }] } });
    expect(r.docs).toHaveLength(1);
    expect(r.meta.returnPeriod).toBe("072026");
  });
  it("flat amounts AND a repeated items[] list are not double counted", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", dt: "01-07-2026", txval: 100, igst: 18, items: [{ num: 1, rt: 18, txval: 100, igst: 18 }] }] }] } } });
    expect(r.docs[0]).toMatchObject({ taxable: 10000, igst: 1800 });
  });
  it("non-2B field names (iamt/camt) are flagged instead of silently read as zero tax", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", dt: "01-07-2026", items: [{ txval: 100, iamt: 18 }] }] }] } } });
    expect(r.docs[0].igst).toBe(0);
    expect(r.warnings.join(" ")).toMatch(/no tax fields/);
  });
  it("a file with no readable amounts at all gives a clear error naming GSTR-2A/GSTR-1", () => {
    const f = { data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", idt: "01-07-2026", itms: [{ itm_det: { iamt: 18 } }] }] }] } } };
    expect(() => parseGstr2b(f)).toThrow(/GSTR-2A, GSTR-1/);
  });
  it("a credit note that only has a total is skipped with a reason, not counted as zero tax", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", dt: "01-07-2026", txval: 100, igst: 18 }] }], cdnr: [{ ctin: G1, nt: [{ ntnum: "C1", dt: "01/07/2026", val: 50 }] }] } } });
    expect(r.docs).toHaveLength(1);
    expect(r.skippedRows).toBe(1);
    expect(r.warnings.join(" ")).toMatch(/C1/);
  });
  it("accepts the 'idt' invoice date key and DD/MM/YYYY", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", idt: "01/07/2026", txval: 100, igst: 18 }] }] } } });
    expect(r.docs[0].dateIso).toBe("2026-07-01");
  });
  it("ITC reason text in rsn is passed through unchanged, whether a code or a sentence", () => {
    const t = { data: { docdata: { b2b: [{ ctin: G1, inv: [{ inum: "1", dt: "01-07-2026", txval: 100, igst: 18, itcavl: "N", rsn: "Place of supply and supplier state mismatch" }] }] } } };
    const r = itcAtRisk({ gstr2b: t, purchase_register: `GSTIN,Invoice No,Invoice Date,Taxable Value,IGST\n${G1},1,01-07-2026,100,18` });
    expect(JSON.stringify(r)).toContain("Place of supply and supplier state mismatch");
    expect(r.itc_at_risk_total.total).toBe(18);
  });
});
