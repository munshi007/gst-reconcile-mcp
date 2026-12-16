import { describe, expect, it } from "vitest";
import { parseBooks } from "../src/lib/books.js";
import { parseCsv } from "../src/lib/csv.js";
import { daysBetween, parseDate } from "../src/lib/dates.js";
import { parseGstr2b } from "../src/lib/gstr2b.js";
import { checkChar, makeGstin, validateGstin } from "../src/lib/gstin.js";
import { ParseError, parseMoney, rupees } from "../src/lib/money.js";
import { fyCompatible, normalizeDocNo, strongDocNo } from "../src/lib/normalize.js";

describe("money", () => {
  it("parses numbers and messy strings to paise", () => {
    expect(parseMoney(152.54)).toBe(15254);
    expect(parseMoney("₹ 1,23,456.50")).toBe(12345650);
    expect(parseMoney("(1,200.00)")).toBe(-120000);
    expect(parseMoney("-50")).toBe(-5000);
    expect(parseMoney("1200 Cr")).toBe(120000);
    expect(parseMoney("Rs. 10")).toBe(1000);
    expect(parseMoney("-")).toBe(0);
    expect(parseMoney("")).toBeNull();
    expect(parseMoney(undefined)).toBeNull();
    expect(parseMoney(0.1 + 0.2)).toBe(30); // no float drift
  });
  it("rejects text", () => {
    expect(() => parseMoney("abc")).toThrow(ParseError);
    expect(() => parseMoney("12abc")).toThrow(ParseError);
    expect(() => parseMoney(Number.NaN)).toThrow(ParseError);
  });
  it("converts back to rupees", () => {
    expect(rupees(12345)).toBe(123.45);
  });
});

describe("dates", () => {
  it("reads day-first, ISO, month names, Excel serials and strips times", () => {
    expect(parseDate("08-11-2024")?.iso).toBe("2024-11-08");
    expect(parseDate("8/11/2024")?.iso).toBe("2024-11-08");
    expect(parseDate("08.11.24")?.iso).toBe("2024-11-08");
    expect(parseDate("2024-11-08")?.iso).toBe("2024-11-08");
    expect(parseDate("2024-11-08T00:00:00")?.iso).toBe("2024-11-08");
    expect(parseDate("08-11-2024 10:30")?.iso).toBe("2024-11-08");
    expect(parseDate("08-Nov-2024")?.iso).toBe("2024-11-08");
    expect(parseDate("8 November 2024")?.iso).toBe("2024-11-08");
    expect(parseDate(45604)?.iso).toBe("2024-11-08"); // Excel serial
  });
  it("derives the Indian financial year", () => {
    expect(parseDate("31-03-2025")?.fy).toBe("2024-25");
    expect(parseDate("01-04-2025")?.fy).toBe("2025-26");
    expect(parseDate("15-11-2024")?.fy).toBe("2024-25");
    expect(parseDate("15-02-2099")?.fy).toBe("2098-99");
  });
  it("rejects impossible or empty dates", () => {
    expect(parseDate("31-02-2024")).toBeNull();
    expect(parseDate("32-01-2024")).toBeNull();
    expect(parseDate("13-13-2024")).toBeNull();
    expect(parseDate("")).toBeNull();
    expect(parseDate("not a date")).toBeNull();
    expect(parseDate(5)).toBeNull();
  });
  it("counts days", () => {
    expect(daysBetween("2024-11-10", "2024-11-08")).toBe(2);
    expect(daysBetween("2024-11-08", "2024-11-10")).toBe(-2);
  });
});

describe("gstin", () => {
  // GSTINs from public GSTN-payload samples; used only to verify the checksum algorithm
  const known = [
    "24AACFI9070L1Z5", "24AAECJ6878N1ZU", "27AAGCG4576J1Z6", "24AAWFG9936H1ZP",
    "06AACCG0527D1Z8", "32BEGPM1696R1ZU", "24ACRPP7935N1ZO",
  ];
  it("accepts real GSTINs (checksum algorithm verified)", () => {
    for (const g of known) {
      const r = validateGstin(g);
      expect(r.checksumOk, g).toBe(true);
      expect(r.valid, g).toBe(true);
    }
  });
  it("detects a wrong check character and reports the expected one", () => {
    const r = validateGstin("24AACFI9070L1Z4");
    expect(r.checksumOk).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.expectedCheckChar).toBe("5");
    expect(r.problems.join(" ")).toMatch(/Checksum mismatch/);
  });
  it("reports state, PAN, entity type; tolerates case and spaces", () => {
    const r = validateGstin(" 27aagcg4576j1z6 ");
    expect(r.valid).toBe(true);
    expect(r.state).toBe("Maharashtra");
    expect(r.pan).toBe("AAGCG4576J");
    expect(r.entityType).toBe("Company");
  });
  it("rejects wrong length, bad format and unknown state", () => {
    expect(validateGstin("123").valid).toBe(false);
    expect(validateGstin("").valid).toBe(false);
    expect(validateGstin("ABAACFI9070L1Z5").formatOk).toBe(false);
    const bad = makeGstin("55", "AABCK2222K");
    expect(validateGstin(bad).state).toBeUndefined();
    expect(validateGstin(bad).valid).toBe(false);
  });
  it("makeGstin produces valid GSTINs", () => {
    expect(validateGstin(makeGstin("27", "AABCK2222K")).valid).toBe(true);
    expect(checkChar("27AABCK2222K1Z")).toHaveLength(1);
  });
});

describe("csv", () => {
  it("handles quotes, embedded commas/newlines and escaped quotes", () => {
    const rows = parseCsv('a,b,c\n1,"x, y","say ""hi"""\n2,"line1\nline2",z\n');
    expect(rows).toEqual([["a", "b", "c"], ["1", "x, y", 'say "hi"'], ["2", "line1\nline2", "z"]]);
  });
  it("detects semicolon and tab delimiters, strips BOM, skips blank lines, handles CRLF", () => {
    expect(parseCsv("﻿a;b\r\n\r\n1;2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("normalize", () => {
  it("normalises invoice numbers conservatively", () => {
    expect(normalizeDocNo("INV/0045")).toBe("INV45");
    expect(normalizeDocNo("inv-45")).toBe("INV45");
    expect(normalizeDocNo(" INV 45 ")).toBe("INV45");
    expect(normalizeDocNo("0001/0023")).toBe("123");
    expect(normalizeDocNo("100")).toBe("100"); // zeros inside a number are kept
    expect(normalizeDocNo("0")).toBe("0");
  });
  it("strong form strips financial-year tags and keeps digits", () => {
    expect(strongDocNo("INV/45/24-25")).toBe("45");
    expect(strongDocNo("INV-0045")).toBe("45");
    expect(strongDocNo("KST/2024-25/101")).toBe("101");
    expect(strongDocNo("ABC")).toBe("");
    expect(strongDocNo("INV/2024-2025/7")).toBe("7");
    expect(strongDocNo("45/24-25")).toBe("45"); // "45/24" is not a year tag
    expect(strongDocNo("12/13")).toBe(""); // looks entirely like a year tag; an empty strong number is never used to match
    expect(strongDocNo("INV/30/55")).toBe("3055"); // not consecutive: kept
  });
  it("financial-year compatibility treats unknown as compatible", () => {
    expect(fyCompatible(undefined, "2024-25")).toBe(true);
    expect(fyCompatible("2024-25", "2025-26")).toBe(false);
  });
});

describe("books parser", () => {
  it("reads loosely named CSV headers, ignoring title lines above the header", () => {
    const csv = [
      "Purchase Register - Nov 2024,,,,",
      "Company: Demo Pvt Ltd,,,,",
      "GSTIN/UIN,Particulars,Supplier Invoice No.,Supplier Invoice Date,Taxable Value,IGST,Central Tax,State/UT Tax",
      '27AAGCG4576J1Z6,"ABC, Traders",A-1,08-11-2024,"1,000.00",0,90,90',
    ].join("\n");
    const r = parseBooks(csv);
    expect(r.docs).toHaveLength(1);
    expect(r.docs[0]).toMatchObject({ gstin: "27AAGCG4576J1Z6", name: "ABC, Traders", docNo: "A-1", taxable: 100000, cgst: 9000, sgst: 9000, kind: "INV", fy: "2024-25" });
  });
  it("accepts a JSON array, a JSON string and an object wrapper", () => {
    const rows = [{ gstin: "27AAGCG4576J1Z6", invoice_no: "1", taxable_value: 100, igst: 18 }];
    expect(parseBooks(rows).docs).toHaveLength(1);
    expect(parseBooks(JSON.stringify(rows)).docs).toHaveLength(1);
    expect(parseBooks({ rows }).docs).toHaveLength(1);
  });
  it("accepts an array of arrays with a header row", () => {
    const r = parseBooks([["GSTIN", "Invoice No", "Taxable Value", "IGST"], ["27AAGCG4576J1Z6", "9", 100, 18]]);
    expect(r.docs[0].igst).toBe(1800);
  });
  it("detects credit and debit notes by type text or negative amounts and stores absolutes", () => {
    const r = parseBooks("GSTIN,Invoice No,Taxable Value,IGST,Type\n27AAGCG4576J1Z6,1,-100,-18,\n27AAGCG4576J1Z6,2,100,18,Credit Note\n27AAGCG4576J1Z6,3,100,18,Debit Note\n27AAGCG4576J1Z6,4,100,18,Tax Invoice");
    expect(r.docs.map((d) => d.kind)).toEqual(["CN", "CN", "DN", "INV"]);
    expect(r.docs[0].taxable).toBe(10000);
  });
  it("derives taxable value from the gross when only the gross is given", () => {
    const r = parseBooks("GSTIN,Invoice No,Invoice Value,IGST\n27AAGCG4576J1Z6,1,118,18");
    expect(r.docs[0].taxable).toBe(10000);
  });
  it("skips unreadable rows with a warning, never silently", () => {
    const r = parseBooks("GSTIN,Invoice No,Taxable Value,IGST\n27AAGCG4576J1Z6,1,abc,18\n,2,100,18\n27AAGCG4576J1Z6,3,100,18");
    expect(r.docs).toHaveLength(1);
    expect(r.skippedRows).toBe(2);
    expect(r.warnings.join(" ")).toMatch(/Row 1 skipped/);
    expect(r.warnings.join(" ")).toMatch(/Row 2 skipped/);
  });
  it("ignores fully blank lines such as totals rows", () => {
    const r = parseBooks("GSTIN,Invoice No,Taxable Value,IGST\n27AAGCG4576J1Z6,1,100,18\n,,100,18");
    expect(r.docs).toHaveLength(1);
    expect(r.skippedRows).toBe(0);
  });
  it("gives actionable errors", () => {
    expect(() => parseBooks("")).toThrow(/empty/);
    expect(() => parseBooks("Name,Amount\nx,1")).toThrow(/header row/);
    expect(() => parseBooks("GSTIN,Invoice No,Taxable Value\n27AAGCG4576J1Z6,1,100")).toThrow(/tax column/);
    expect(() => parseBooks("GSTIN,Invoice No,IGST\n27AAGCG4576J1Z6,1,100")).toThrow(/Taxable Value/);
    expect(() => parseBooks("[not json")).toThrow(ParseError);
    expect(() => parseBooks([])).toThrow(/no rows/);
  });
  it("warns on unreadable dates and reverse charge flag is read", () => {
    const r = parseBooks("GSTIN,Invoice No,Invoice Date,Taxable Value,IGST,Reverse Charge\n27AAGCG4576J1Z6,1,someday,100,18,Y");
    expect(r.warnings.join(" ")).toMatch(/could not read date/);
    expect(r.docs[0].rcm).toBe(true);
  });
});

describe("GSTR-2B parser", () => {
  const flat = {
    chksum: "x",
    data: {
      gstin: "27AAGCG4576J1Z6", rtnprd: "112024", gendt: "14-12-2024", version: "1.0",
      docdata: {
        b2b: [{ ctin: "24AACFI9070L1Z5", trdnm: "S", inv: [{ inum: "A/1", dt: "08-11-2024", val: 118, rev: "N", itcavl: "Y", txval: 100, igst: 18, cgst: 0, sgst: 0, cess: 0 }] }],
        cdnr: [{ ctin: "24AACFI9070L1Z5", nt: [{ ntnum: "C1", typ: "C", dt: "09-11-2024", val: 11.8, txval: 10, igst: 1.8 }, { ntnum: "D1", typ: "D", dt: "09-11-2024", txval: 5, igst: 0.9 }] }],
        impg: [{ boenum: "1" }],
        isd: [{ ctin: "x" }],
      },
    },
  };
  it("reads the portal layout: invoices, credit and debit notes, meta, unreconciled sections", () => {
    const r = parseGstr2b(flat);
    expect(r.meta).toMatchObject({ recipientGstin: "27AAGCG4576J1Z6", returnPeriod: "112024", generatedOn: "14-12-2024" });
    expect(r.docs.map((d) => [d.docNo, d.kind])).toEqual([["A/1", "INV"], ["C1", "CN"], ["D1", "DN"]]);
    expect(r.docs[0]).toMatchObject({ taxable: 10000, igst: 1800, dateIso: "2024-11-08", itcavl: "Y" });
    expect(r.notReconciled).toEqual({ impg: 1, isd: 1 });
  });
  it("reads the older layout with amounts in items[] and sums them", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: "24AACFI9070L1Z5", inv: [{ inum: "1", dt: "01-12-2023", items: [{ txval: 100, igst: 18 }, { txval: 50, igst: 9 }] }] }] } } });
    expect(r.docs[0]).toMatchObject({ taxable: 15000, igst: 2700 });
  });
  it("accepts a JSON string, API-style wrapper, split files and upper-case keys", () => {
    expect(parseGstr2b(JSON.stringify(flat)).docs).toHaveLength(3);
    expect(parseGstr2b({ code: 200, data: { status_cd: "1", data: flat } }).docs).toHaveLength(3);
    const part1 = { data: { docdata: { b2b: flat.data.docdata.b2b } } };
    const part2 = { data: { docdata: { cdnr: flat.data.docdata.cdnr } } };
    expect(parseGstr2b([part1, part2]).docs).toHaveLength(3);
    const upper = JSON.parse(JSON.stringify(flat).replace(/"(\w+)":/g, (_m, k: string) => `"${k.toUpperCase()}":`));
    expect(parseGstr2b(upper).docs).toHaveLength(3);
  });
  it("marks reverse charge, amendments, ITC flags and IMS status", () => {
    const r = parseGstr2b({ data: { docdata: { b2ba: [{ ctin: "24AACFI9070L1Z5", inv: [{ oinum: "OLD/1", oidt: "01-10-2024", inum: "NEW/1", dt: "01-10-2024", rev: "Y", itcavl: "N", rsn: "P", imsStatus: "R", txval: 10, igst: 1.8 }] }] } } });
    expect(r.docs[0]).toMatchObject({ docNo: "NEW/1", amendedFromNo: "OLD/1", rcm: true, itcavl: "N", rsn: "P", ims: "R", section: "b2ba" });
  });
  it("skips a bad document with a warning instead of failing the whole file", () => {
    const r = parseGstr2b({ data: { docdata: { b2b: [{ ctin: "24AACFI9070L1Z5", inv: [{ inum: "1", txval: "oops" }, { inum: "2", txval: 5 }] }] } } });
    expect(r.docs).toHaveLength(1);
    expect(r.skippedRows).toBe(1);
  });
  it("gives actionable errors", () => {
    expect(() => parseGstr2b("")).toThrow(/empty/);
    expect(() => parseGstr2b("{nope")).toThrow(/valid JSON/);
    expect(() => parseGstr2b({ hello: "world" })).toThrow(/docdata/);
    expect(() => parseGstr2b([])).toThrow(ParseError);
  });
});
