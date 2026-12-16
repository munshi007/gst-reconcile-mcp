/**
 * GSTR-2B JSON parser.
 *
 * Structure (from the GSTN payload schema, see README): { chksum, data: { gstin, rtnprd, gendt, version,
 * itcsumm, cpsumm, docdata: { b2b, b2ba, cdnr, cdnra, isd, isda, impg, impgsez, ecom, ... } } }.
 *   - dates are DD-MM-YYYY, rtnprd is MMYYYY
 *   - invoices (b2b/b2ba) live in supplier.inv[], notes (cdnr/cdnra) in supplier.nt[]
 *   - amounts are either flat on the document (newer files) or in items[] (older files)
 *   - note kind is `typ` = C (credit) or D (debit); values are positive
 * The parser also accepts the API-style wrapper some tools add around the file, split (paginated)
 * files passed as an array, and upper-case keys.
 */

import { parseDate } from "./dates.js";
import { normalizeGstin } from "./gstin.js";
import { parseMoney, ParseError } from "./money.js";
import type { Doc, Gstr2bMeta, Gstr2bParseResult, Kind } from "./types.js";

/** Upper bound on documents in one request (keeps a single call from monopolising the server). */
export const MAX_GSTR2B_DOCS = 100_000;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const MAX_DEPTH = 40;
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Recursively lower-case object keys (values untouched). Prototype-safe and depth-limited. */
function lowerKeys(v: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new ParseError("gstr2b JSON is nested too deeply to be a GSTR-2B file.");
  if (Array.isArray(v)) return v.map((x) => lowerKeys(x, depth + 1));
  if (isObj(v)) {
    const out: Obj = Object.create(null);
    for (const [k, val] of Object.entries(v)) {
      const key = k.toLowerCase();
      if (BAD_KEYS.has(key)) continue;
      out[key] = lowerKeys(val, depth + 1);
    }
    return out;
  }
  return v;
}

const DOC_SECTIONS = ["b2b", "b2ba", "cdnr", "cdnra", "isd", "isda", "impg", "impgsez", "impga", "impgasez", "ecom", "ecoma"];

/** Walk down `data` wrappers until the node holding `docdata` (or the sections themselves) is found. */
function findNode(root: unknown): { docdata: Obj; meta: Obj } | null {
  let node: unknown = root;
  for (let depth = 0; depth < 6 && isObj(node); depth++) {
    if (isObj(node.docdata)) return { docdata: node.docdata, meta: node };
    if (DOC_SECTIONS.some((s) => Array.isArray(node && (node as Obj)[s]))) return { docdata: node as Obj, meta: node as Obj };
    node = node.data;
  }
  return null;
}

/** Amounts are stored as absolute paise; the document kind (invoice / credit note) carries the sign. */
function num(v: unknown): number {
  const p = parseMoney(v);
  return Math.abs(p ?? 0);
}

interface Amounts {
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

function amountsOf(doc: Obj): (Amounts & { found: boolean; taxFound: boolean }) {
  const hasTax = (o: Obj) => o.igst !== undefined || o.cgst !== undefined || o.sgst !== undefined || o.cess !== undefined;
  const flat = doc.txval !== undefined || doc.igst !== undefined || doc.cgst !== undefined || doc.sgst !== undefined || doc.cess !== undefined;
  if (flat) {
    return { found: true, taxFound: hasTax(doc), taxable: num(doc.txval), igst: num(doc.igst), cgst: num(doc.cgst), sgst: num(doc.sgst), cess: num(doc.cess) };
  }
  const a = { found: false, taxFound: false, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  if (Array.isArray(doc.items)) {
    for (const it of doc.items) {
      if (!isObj(it)) continue;
      if (it.txval !== undefined || hasTax(it)) a.found = true;
      if (hasTax(it)) a.taxFound = true;
      a.taxable += num(it.txval);
      a.igst += num(it.igst);
      a.cgst += num(it.cgst);
      a.sgst += num(it.sgst);
      a.cess += num(it.cess);
    }
  }
  return a;
}

function mergeDocdata(parts: Obj[]): Obj {
  const merged: Obj = {};
  for (const p of parts) {
    for (const [k, v] of Object.entries(p)) {
      if (Array.isArray(v)) {
        merged[k] = [...((merged[k] as unknown[]) ?? []), ...v];
      } else if (merged[k] === undefined) {
        merged[k] = v;
      }
    }
  }
  return merged;
}

export function parseGstr2b(input: unknown): Gstr2bParseResult {
  let data: unknown = input;
  if (typeof data === "string") {
    const t = data.trim();
    if (t === "") throw new ParseError("gstr2b is empty");
    try {
      data = JSON.parse(t);
    } catch {
      throw new ParseError("gstr2b is not valid JSON. Paste the full contents of the GSTR-2B JSON file downloaded from the GST portal.");
    }
  }
  const files = Array.isArray(data) ? data : [data];
  if (files.length === 0) throw new ParseError("gstr2b has no content");

  const docdataParts: Obj[] = [];
  const meta: Gstr2bMeta = {};
  const fileWarnings: string[] = [];
  const periods = new Set<string>();
  const recipients = new Set<string>();
  for (let fi = 0; fi < files.length; fi++) {
    let f: unknown = files[fi];
    if (typeof f === "string") {
      try {
        f = JSON.parse(f);
      } catch {
        throw new ParseError(`gstr2b file ${fi + 1} of ${files.length} is not valid JSON.`);
      }
    }
    const found = findNode(lowerKeys(f));
    if (!found) {
      if (files.length > 1) fileWarnings.push(`gstr2b file ${fi + 1} of ${files.length} has no invoice data and was ignored.`);
      continue;
    }
    if (typeof found.meta.rtnprd === "string") periods.add(found.meta.rtnprd);
    if (typeof found.meta.gstin === "string") recipients.add(normalizeGstin(found.meta.gstin));
    // remember which file (return period) each supplier block came from
    if (typeof found.meta.rtnprd === "string") {
      for (const v of Object.values(found.docdata)) {
        if (Array.isArray(v)) for (const e of v) if (isObj(e)) e.__period = found.meta.rtnprd;
      }
    }
    docdataParts.push(found.docdata);
    const m = found.meta;
    meta.recipientGstin ??= typeof m.gstin === "string" ? normalizeGstin(m.gstin) : undefined;
    meta.returnPeriod ??= typeof m.rtnprd === "string" ? m.rtnprd : undefined;
    meta.generatedOn ??= typeof m.gendt === "string" ? m.gendt : undefined;
    meta.version ??= typeof m.version === "string" ? m.version : undefined;
  }
  if (docdataParts.length === 0) {
    throw new ParseError(
      'Could not find invoice data in gstr2b. Expected the GSTR-2B JSON from the GST portal with a "data" > "docdata" > "b2b" section.',
    );
  }
  const docdata = mergeDocdata(docdataParts);

  const docs: Doc[] = [];
  const warnings: string[] = [...fileWarnings];
  if (periods.size > 1) warnings.push(`The GSTR-2B files cover different return periods (${[...periods].join(", ")}). Documents are matched across all of them and each one shows the period it appeared in; an invoice that first shows up in a later period was filed late by the supplier.`);
  if (recipients.size > 1) warnings.push(`The GSTR-2B files belong to different GSTINs (${[...recipients].join(", ")}).`);
  let skipped = 0;
  let counter = 0;
  let noTaxFields = 0;
  const warn = (m: string) => {
    if (warnings.length < 25) warnings.push(m);
    else if (warnings.length === 25) warnings.push("... more warnings suppressed");
  };

  const invoiceSections: Array<{ key: string; amended: boolean }> = [
    { key: "b2b", amended: false },
    { key: "b2ba", amended: true },
  ];
  for (const { key, amended } of invoiceSections) {
    const suppliers = docdata[key];
    if (!Array.isArray(suppliers)) continue;
    for (const s of suppliers) {
      if (!isObj(s)) continue;
      const ctin = normalizeGstin(s.ctin);
      for (const inv of Array.isArray(s.inv) ? s.inv : []) {
        if (!isObj(inv)) continue;
        counter++;
        try {
          const d = parseDate(inv.dt ?? inv.idt);
          const a = amountsOf(inv);
          if (!a.found) throw new ParseError("no readable tax amounts (expected txval/igst/cgst/sgst/cess on the document or inside items[])");
          if (!a.taxFound && a.taxable > 0) noTaxFields++;
          const od = amended ? parseDate(inv.oidt) : null;
          docs.push({
            src: "2b",
            ref: `${key}#${counter}`,
            section: key,
            period: typeof s.__period === "string" ? s.__period : undefined,
            gstin: ctin,
            name: typeof s.trdnm === "string" ? s.trdnm : undefined,
            docNo: String(inv.inum ?? "").trim(),
            kind: "INV",
            dateIso: d?.iso,
            fy: d?.fy,
            taxable: a.taxable, igst: a.igst, cgst: a.cgst, sgst: a.sgst, cess: a.cess,
            value: parseMoney(inv.val) ?? undefined,
            rcm: String(inv.rev ?? "").toUpperCase() === "Y",
            itcavl: inv.itcavl !== undefined ? String(inv.itcavl).toUpperCase() : undefined,
            rsn: typeof inv.rsn === "string" && inv.rsn !== "" ? inv.rsn : undefined,
            ims: typeof inv.imsstatus === "string" ? inv.imsstatus.toUpperCase() : undefined,
            amendedFromNo: amended && inv.oinum ? String(inv.oinum).trim() : undefined,
            amendedFromDate: od?.iso,
          });
        } catch (e) {
          skipped++;
          warn(`${key} invoice "${String(inv.inum ?? "?")}" from ${ctin} skipped: ${(e as Error).message}`);
        }
      }
    }
  }

  const noteSections: Array<{ key: string; amended: boolean }> = [
    { key: "cdnr", amended: false },
    { key: "cdnra", amended: true },
  ];
  for (const { key, amended } of noteSections) {
    const suppliers = docdata[key];
    if (!Array.isArray(suppliers)) continue;
    for (const s of suppliers) {
      if (!isObj(s)) continue;
      const ctin = normalizeGstin(s.ctin);
      for (const nt of Array.isArray(s.nt) ? s.nt : []) {
        if (!isObj(nt)) continue;
        counter++;
        try {
          const t = String(nt.typ ?? nt.ntty ?? "").toUpperCase();
          const kind: Kind = t === "D" ? "DN" : "CN";
          if (t !== "C" && t !== "D") warn(`${key} note "${String(nt.ntnum ?? "?")}" from ${ctin} has no C/D type; treated as credit note`);
          const d = parseDate(nt.dt ?? nt.idt);
          const a = amountsOf(nt);
          if (!a.found) throw new ParseError("no readable tax amounts (expected txval/igst/cgst/sgst/cess on the document or inside items[])");
          if (!a.taxFound && a.taxable > 0) noTaxFields++;
          const od = amended ? parseDate(nt.ontdt) : null;
          docs.push({
            src: "2b",
            ref: `${key}#${counter}`,
            section: key,
            period: typeof s.__period === "string" ? s.__period : undefined,
            gstin: ctin,
            name: typeof s.trdnm === "string" ? s.trdnm : undefined,
            docNo: String(nt.ntnum ?? "").trim(),
            kind,
            dateIso: d?.iso,
            fy: d?.fy,
            taxable: a.taxable, igst: a.igst, cgst: a.cgst, sgst: a.sgst, cess: a.cess,
            value: parseMoney(nt.val) ?? undefined,
            rcm: String(nt.rev ?? "").toUpperCase() === "Y",
            itcavl: nt.itcavl !== undefined ? String(nt.itcavl).toUpperCase() : undefined,
            rsn: typeof nt.rsn === "string" && nt.rsn !== "" ? nt.rsn : undefined,
            ims: typeof nt.imsstatus === "string" ? nt.imsstatus.toUpperCase() : undefined,
            amendedFromNo: amended && nt.ontnum ? String(nt.ontnum).trim() : undefined,
            amendedFromDate: od?.iso,
          });
        } catch (e) {
          skipped++;
          warn(`${key} note "${String(nt.ntnum ?? "?")}" from ${ctin} skipped: ${(e as Error).message}`);
        }
      }
    }
  }

  const notReconciled: Record<string, number> = {};
  for (const key of ["isd", "isda", "impg", "impgsez", "impga", "impgasez", "ecom", "ecoma"]) {
    const v = docdata[key];
    if (Array.isArray(v) && v.length > 0) notReconciled[key] = v.length;
  }

  if (docs.length === 0 && skipped > 0) {
    throw new ParseError(
      `None of the ${skipped} documents in this file had readable tax amounts (expected the fields txval, igst, cgst, sgst, cess, directly on each document or inside items[]). ` +
        "This may be a different return type (GSTR-2A, GSTR-1) or a converted file. Please use the GSTR-2B JSON downloaded from the GST portal.",
    );
  }
  if (noTaxFields > 0) {
    warn(`${noTaxFields} GSTR-2B document(s) have a taxable value but no tax fields (igst/cgst/sgst/cess), so their tax was read as 0. If your file uses other field names (for example iamt/camt/samt), results for those documents are wrong; use the GSTR-2B JSON from the GST portal.`);
  }
  const undated = docs.filter((d) => !d.dateIso).length;
  if (undated > 0) warn(`${undated} GSTR-2B document(s) have no readable date (expected DD-MM-YYYY in "dt"); date checks are skipped for them.`);
  if (docs.length > MAX_GSTR2B_DOCS) {
    throw new ParseError(`GSTR-2B has ${docs.length} documents; the limit is ${MAX_GSTR2B_DOCS} per request. Reconcile one return period at a time.`);
  }
  if (docs.length === 0 && Object.keys(notReconciled).length === 0) {
    warn("The GSTR-2B file contains no invoices or notes (b2b, cdnr).");
  }
  return { docs, warnings, skippedRows: skipped, meta, notReconciled };
}
