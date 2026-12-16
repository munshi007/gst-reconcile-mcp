/**
 * Purchase-register parser. Accepts CSV text, a JSON array of row objects, an array of arrays,
 * or a JSON string of any of those. Column names are matched loosely (case, spaces and
 * punctuation ignored) against a list of aliases so exports from Tally, Zoho Books, Busy,
 * Marg or a hand-made Excel sheet work without renaming.
 */

import { parseCsv } from "./csv.js";
import { parseDate } from "./dates.js";
import { normalizeGstin } from "./gstin.js";
import { parseMoney, ParseError } from "./money.js";
import type { Doc, Kind, ParseResult } from "./types.js";

export const MAX_ROWS = 50000;

const ALIASES: Record<string, string[]> = {
  gstin: ["gstin", "suppliergstin", "gstinofsupplier", "ctin", "partygstin", "vendorgstin", "gstinuin", "gstno", "gstnumber", "suppliergstinuin"],
  name: ["suppliername", "party", "partyname", "vendor", "vendorname", "tradename", "trdnm", "name", "particulars", "supplier"],
  docNo: ["invoiceno", "invoicenumber", "invoice", "invno", "billno", "billnumber", "bill", "documentno", "documentnumber", "docno", "supplierinvoiceno", "supplierinvoicenumber", "supplierinvno", "supplierbillno", "inum", "ntnum", "noteno", "notenumber", "creditnoteno", "debitnoteno", "refno", "invoiceid"],
  // order matters: the supplier's invoice date beats a voucher/booking date
  date: ["supplierinvoicedate", "supplierinvdate", "invoicedate", "invdate", "billdate", "notedate", "documentdate", "docdate", "dt", "date"],
  taxable: ["taxablevalue", "taxableamount", "taxableamt", "taxable", "txval", "assessablevalue", "basicvalue", "basicamount", "taxablevalueinr"],
  igst: ["igst", "integratedtax", "igstamount", "igstamt", "integratedgst"],
  cgst: ["cgst", "centraltax", "cgstamount", "cgstamt", "centralgst"],
  sgst: ["sgst", "sgstutgst", "statetax", "stateuttax", "sgstamount", "sgstamt", "utgst", "stategst", "sgstorutgst"],
  cess: ["cess", "cessamount", "cessamt"],
  value: ["invoicevalue", "totalvalue", "grossamount", "grosstotal", "total", "totalamount", "val", "invoiceamount", "billamount", "billvalue", "documentvalue"],
  type: ["type", "doctype", "documenttype", "vouchertype", "notetype", "documentcategory", "transactiontype", "typ"],
  rcm: ["reversecharge", "rcm", "reversechargeapplicable", "rev", "isrcm"],
};

function headerKey(h: unknown): string {
  return String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildColumnMap(headers: unknown[]): Record<string, number> {
  const map: Record<string, number> = {};
  const keys = headers.map(headerKey);
  for (const [field, aliases] of Object.entries(ALIASES)) {
    // exact alias match first, in alias priority order
    for (const alias of aliases) {
      const idx = keys.indexOf(alias);
      if (idx >= 0) {
        map[field] = idx;
        break;
      }
    }
  }
  // Fallbacks for headers such as "GST Identification Number (GSTIN)" or "Party GSTIN/UIN"
  const find = (test: (k: string) => boolean, prefer?: RegExp): number | undefined => {
    const hits = keys.map((k, i) => (k !== "" && test(k) ? i : -1)).filter((i) => i >= 0 && !Object.values(map).includes(i));
    if (hits.length === 0) return undefined;
    return (prefer && hits.find((i) => prefer.test(keys[i]))) ?? hits[0];
  };
  const bad = /recipient|company|your|buyer|customer|billto|shipto/;
  if (map.gstin === undefined) map.gstin = find((k) => k.includes("gstin") && !bad.test(k), /supplier|party|vendor|seller|ctin/) ?? (undefined as unknown as number);
  if (map.docNo === undefined) map.docNo = find((k) => /(invoice|bill|document|note|inv)(no|num|number)/.test(k) && !k.includes("date")) ?? (undefined as unknown as number);
  if (map.taxable === undefined) map.taxable = find((k) => k.includes("taxable")) ?? (undefined as unknown as number);
  if (map.igst === undefined) map.igst = find((k) => k.includes("igst")) ?? (undefined as unknown as number);
  if (map.cgst === undefined) map.cgst = find((k) => k.includes("cgst")) ?? (undefined as unknown as number);
  if (map.sgst === undefined) map.sgst = find((k) => k.includes("sgst") || k.includes("utgst")) ?? (undefined as unknown as number);
  for (const k of Object.keys(map)) if (map[k] === undefined) delete map[k];
  return map;
}

function toKind(raw: unknown, fallbackNegative: boolean): { kind: Kind; explicit: boolean } {
  const s = String(raw ?? "").toLowerCase().trim();
  if (s === "") return { kind: fallbackNegative ? "CN" : "INV", explicit: false };
  if (/credit\s*note|vendor\s*credit|purchase\s*return|^cn$|^c$|cr\.?\s*note|crnote/.test(s)) return { kind: "CN", explicit: true };
  if (/debit|^dn$|^d$|drnote/.test(s)) return { kind: "DN", explicit: true };
  return { kind: fallbackNegative ? "CN" : "INV", explicit: s !== "" };
}

function isTruthyFlag(v: unknown): boolean {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "y" || s === "yes" || s === "true" || s === "1";
}

function tableFromInput(input: unknown): { headers: unknown[]; rows: unknown[][] } {
  let data: unknown = input;
  if (typeof data === "string") {
    const trimmed = data.trim();
    if (trimmed === "") throw new ParseError("purchase_register is empty");
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        data = JSON.parse(trimmed);
      } catch {
        throw new ParseError("purchase_register looks like JSON but could not be parsed. Send CSV text or a valid JSON array of rows.");
      }
    } else {
      const grid = parseCsv(trimmed);
      return pickHeader(grid);
    }
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const arr = ["rows", "data", "invoices", "records", "purchases", "purchase_register"].map((k) => obj[k]).find(Array.isArray);
    if (!arr) throw new ParseError("purchase_register object has no rows array (expected key like rows/data/invoices)");
    data = arr;
  }
  if (!Array.isArray(data) || data.length === 0) throw new ParseError("purchase_register has no rows");
  if (data.length > MAX_ROWS) throw new ParseError(`purchase_register has ${data.length} rows; the limit is ${MAX_ROWS}. Split it by month.`);
  if (data.some(Array.isArray)) return pickHeader(data as unknown[][]);

  // array of objects: union of keys is the header row
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const r of data) {
    if (r && typeof r === "object") {
      for (const k of Object.keys(r as object)) {
        if (!seen.has(k)) {
          seen.add(k);
          headers.push(k);
        }
      }
    }
  }
  const rows = data.map((r) => headers.map((h) => (r && typeof r === "object" ? (r as Record<string, unknown>)[h] : undefined)));
  return { headers, rows };
}

/** Find the header row among the first 15 rows (Tally exports have title lines on top). */
function pickHeader(rawGrid: unknown[][]): { headers: unknown[]; rows: unknown[][] } {
  const grid = rawGrid.filter(Array.isArray) as unknown[][];
  if (grid.length > MAX_ROWS + 15) throw new ParseError(`purchase_register has ${grid.length} rows; the limit is ${MAX_ROWS}. Split it by month.`);
  for (let i = 0; i < Math.min(grid.length, 15); i++) {
    const map = buildColumnMap(grid[i]);
    if (map.gstin !== undefined && map.docNo !== undefined) {
      return { headers: grid[i], rows: grid.slice(i + 1) };
    }
  }
  throw new ParseError(
    "Could not find the header row. The purchase register needs at least a supplier GSTIN column and an invoice number column " +
      '(for example "Supplier GSTIN" and "Invoice No"). Call get_sample_data to see the expected layout.',
  );
}

export function parseBooks(input: unknown): ParseResult {
  const { headers, rows } = tableFromInput(input);
  const map = buildColumnMap(headers);
  const warnings: string[] = [];

  if (map.gstin === undefined || map.docNo === undefined) {
    throw new ParseError('Purchase register needs a supplier GSTIN column and an invoice number column ("Supplier GSTIN", "Invoice No").');
  }
  const hasTaxCols = map.igst !== undefined || map.cgst !== undefined || map.sgst !== undefined || map.cess !== undefined;
  if (!hasTaxCols) {
    throw new ParseError("Purchase register needs at least one tax column (IGST, CGST, SGST or Cess) so it can be compared with GSTR-2B.");
  }
  if (map.taxable === undefined && map.value === undefined) {
    throw new ParseError('Purchase register needs a "Taxable Value" column (or an "Invoice Value" column).');
  }
  if (map.date === undefined) warnings.push("No invoice date column found: date checks and financial-year matching are skipped.");
  else {
    const dateCols = headers.map((h, i) => ({ h: String(h ?? ""), i })).filter(({ h, i }) => /date/i.test(h) && i !== map.date);
    if (dateCols.length > 0) {
      warnings.push(`Using "${String(headers[map.date])}" as the invoice date; other date column(s) ignored: ${dateCols.map((c) => `"${c.h}"`).join(", ")}. Rename the column if that is wrong.`);
    }
  }

  const docs: Doc[] = [];
  let skipped = 0;
  const MAX_WARN = 25;
  const warn = (msg: string) => {
    if (warnings.length < MAX_WARN) warnings.push(msg);
    else if (warnings.length === MAX_WARN) warnings.push("... more warnings suppressed");
  };

  rows.forEach((row, i) => {
    const rowNo = i + 1;
    if (!Array.isArray(row)) return;
    const get = (f: string) => (map[f] === undefined ? undefined : row[map[f]]);
    const gstin = normalizeGstin(get("gstin"));
    const docNo = String(get("docNo") ?? "").trim();
    if (gstin === "" && docNo === "") return; // blank / total line
    if (gstin === "" || docNo === "") {
      skipped++;
      warn(`Row ${rowNo} skipped: missing ${gstin === "" ? "GSTIN" : "invoice number"}`);
      return;
    }
    try {
      let taxable = parseMoney(get("taxable"));
      const igst = parseMoney(get("igst")) ?? 0;
      const cgst = parseMoney(get("cgst")) ?? 0;
      const sgst = parseMoney(get("sgst")) ?? 0;
      const cess = parseMoney(get("cess")) ?? 0;
      const value = parseMoney(get("value"));
      const taxSum = igst + cgst + sgst + cess;
      if (taxable === null) {
        if (value === null) throw new ParseError("no taxable value or invoice value");
        taxable = value - taxSum; // derive when only the gross is given
      }
      const negative = taxable < 0 || (taxable === 0 && taxSum < 0);
      const { kind, explicit } = toKind(get("type"), negative);
      if (negative && explicit && kind === "INV") warn(`Row ${rowNo}: negative amounts on a row typed as invoice; amounts used as absolute values`);
      const d = parseDate(get("date"));
      if (map.date !== undefined && !d && String(get("date") ?? "").trim() !== "") warn(`Row ${rowNo}: could not read date "${get("date")}" (use DD-MM-YYYY)`);
      docs.push({
        src: "books",
        ref: String(rowNo),
        gstin,
        name: map.name !== undefined ? String(get("name") ?? "").trim() || undefined : undefined,
        docNo,
        kind,
        dateIso: d?.iso,
        fy: d?.fy,
        taxable: Math.abs(taxable),
        igst: Math.abs(igst),
        cgst: Math.abs(cgst),
        sgst: Math.abs(sgst),
        cess: Math.abs(cess),
        value: value === null ? undefined : Math.abs(value),
        rcm: map.rcm !== undefined ? isTruthyFlag(get("rcm")) : undefined,
      });
    } catch (e) {
      skipped++;
      warn(`Row ${rowNo} skipped: ${(e as Error).message}`);
    }
  });

  if (docs.length === 0) {
    throw new ParseError(`No usable rows found in the purchase register.${warnings.length ? " First problems: " + [...warnings.filter((w) => w.startsWith("Row")), ...warnings.filter((w) => !w.startsWith("Row"))].slice(0, 3).join("; ") : ""}`);
  }
  return { docs, warnings, skippedRows: skipped };
}
