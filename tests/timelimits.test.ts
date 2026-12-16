import { describe, expect, it } from "vitest";
import { itcAtRisk, reconcileGstr2b, supplierFollowup } from "../src/tools.js";
import { itcDeadline } from "../src/lib/watch.js";
import { parseGstr2b } from "../src/lib/gstr2b.js";
import { sampleGstr2b, samplePurchaseRegisterCsv } from "../src/sample.js";

const base = () => ({ gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() });
const G = "27AAACR5055K1Z7";
const HDR = "Supplier GSTIN,Invoice No,Invoice Date,Taxable Value,IGST\n";

describe("Sec 16(4) deadline", () => {
  it("is 30 November after the financial year end", () => {
    expect(itcDeadline("2025-04-01").deadline).toBe("2026-11-30"); // FY 2025-26
    expect(itcDeadline("2026-03-31").deadline).toBe("2026-11-30"); // last day of FY 2025-26
    expect(itcDeadline("2026-04-01").deadline).toBe("2027-11-30");
    expect(itcDeadline("2024-11-10").deadline).toBe("2025-11-30");
  });
  it("uses the Sec 16(5) relief date for FY 2017-18 to 2020-21", () => {
    for (const d of ["2017-07-01", "2019-01-15", "2021-03-31"]) expect(itcDeadline(d).deadline).toBe("2021-11-30");
    expect(itcDeadline("2021-04-01").deadline).toBe("2022-11-30");
  });
});

describe("time_limits in itc_at_risk", () => {
  it("flags passed deadlines relative to as_of", () => {
    const r: any = itcAtRisk({ ...base(), as_of: "16-12-2026" });
    const w = r.time_limits.sec_16_4_deadline_watch;
    expect(w.deadline_passed.count).toBe(2);
    expect(w.rows[0].last_date_to_claim).toBe("30-11-2025");
  });
  it("same data is not passed or due when as_of is earlier", () => {
    const r: any = itcAtRisk({ ...base(), as_of: "01-12-2024" });
    expect(r.time_limits.sec_16_4_deadline_watch.total).toBe(0);
    expect(r.time_limits.rule_37_payment_check.invoices_older_than_180_days).toBe(0);
  });
  it("due_soon appears inside the 90-day window", () => {
    const r: any = itcAtRisk({ ...base(), as_of: "15-09-2025" });
    const w = r.time_limits.sec_16_4_deadline_watch;
    expect(w.due_within_90_days.count).toBe(2);
    expect(w.deadline_passed.count).toBe(0);
    expect(w.rows[0].days_left).toBe(76);
  });
  it("180-day reminder uses invoice date and excludes credit notes", () => {
    const books = HDR + `${G},A1,01-01-2026,1000,180\n${G},A2,01-07-2026,1000,180`;
    const r: any = itcAtRisk({ gstr2b: { data: { rtnprd: "072026", docdata: { b2b: [] } } }, purchase_register: books, as_of: "20-07-2026" });
    expect(r.time_limits.rule_37_payment_check.invoices_older_than_180_days).toBe(1);
    expect(r.time_limits.rule_37_payment_check.rows[0].document_no).toBe("A1");
  });
  it("bad as_of is a clear error", () => {
    expect(() => itcAtRisk({ ...base(), as_of: "banana" })).toThrow(/as_of/);
  });
  it("totals and headline are unchanged by the new sections", () => {
    const r: any = itcAtRisk({ ...base(), as_of: "16-12-2026" });
    expect(r.headline).toContain("Rs 12,780.00");
    expect(reconcileGstr2b(base()).headline).toContain("Rs 12,780.00");
  });
});

describe("itc_bridge", () => {
  it("explains the gap between GSTR-2B and the books exactly on the sample", () => {
    const b: any = (itcAtRisk({ ...base(), as_of: "16-12-2026" }) as any).itc_bridge;
    expect(b.itc_in_purchase_register).toBe(90000);
    expect(b.itc_supported_by_gstr2b).toBe(77220);
    expect(b.gstr2b_available_minus_supported).toBe(4500);
    expect(b.explained_by).toEqual({ gstr2b_documents_not_in_books_itc_available: 5400, credit_notes_in_gstr2b_not_in_books: -900, unexplained_remainder: 0 });
  });
});

describe("several return periods in one request", () => {
  const f = (rtnprd: string, inum: string, dt: string) => ({ data: { gstin: "27AAACD1111D1ZJ", rtnprd, docdata: { b2b: [{ ctin: G, trdnm: "S", inv: [{ inum, dt, txval: 1000, igst: 180, itcavl: "Y" }] }] } } });
  it("tags each document with the period it came from", () => {
    const r = parseGstr2b([f("102026", "1", "05-10-2026"), f("112026", "2", "01-10-2026")]);
    expect(r.docs.map((d) => d.period)).toEqual(["102026", "112026"]);
    expect(r.warnings.join(" ")).toMatch(/different return periods|cover different return periods/);
  });
  it("an invoice filed late is matched in the later period and shows that period", () => {
    const books = HDR + `${G},1,05-10-2026,1000,180\n${G},2,01-10-2026,1000,180`;
    const one: any = reconcileGstr2b({ gstr2b: f("102026", "1", "05-10-2026"), purchase_register: books });
    expect(one.summary.in_books_not_in_2b.count).toBe(1); // invoice 2 missing from October alone
    const both: any = reconcileGstr2b({ gstr2b: [f("102026", "1", "05-10-2026"), f("112026", "2", "01-10-2026")], purchase_register: books, include_matched: true });
    expect(both.summary.in_books_not_in_2b.count).toBe(0);
    const periods = both.matched.rows.map((r: any) => r.gstr2b.gstr2b_period).sort();
    expect(periods).toEqual(["102026", "112026"]);
  });
  it("single-period files are unaffected (no warning)", () => {
    const r = parseGstr2b([f("102026", "1", "05-10-2026"), f("102026", "2", "01-10-2026")]);
    expect(r.warnings.join(" ")).not.toMatch(/return periods/);
  });
});

describe("follow-up still works with the new fields", () => {
  it("keeps the same suppliers", () => {
    expect(supplierFollowup({ ...base(), as_of: "16-12-2026" }).suppliers_total).toBe(3);
  });
});
