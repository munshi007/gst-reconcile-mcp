/**
 * Synthetic sample data (all names, GSTINs and invoices are fictional; GSTINs carry valid
 * checksums so the format checks pass). One document per reconciliation scenario so a user can see
 * every kind of result without uploading anything.
 */

import { makeGstin } from "./lib/gstin.js";

const RECIPIENT = makeGstin("27", "AAACD1111D");
const KALYAN = makeGstin("27", "AABCK2222K"); // Maharashtra supplier
const KALYAN_KA = makeGstin("29", "AABCK2222K"); // same PAN, Karnataka registration
const SURAT = makeGstin("24", "AAFFS3333L"); // Gujarat
const DELHI = makeGstin("07", "AABCD4444M");
const PUNE = makeGstin("27", "AABCP5555N");
const PUNE_TYPO = PUNE.slice(0, 14) + (PUNE[14] === "X" ? "Y" : "X"); // wrong check character
const CHENNAI = makeGstin("33", "AABCC6666P");
const ADVOCATE = makeGstin("27", "ABCPA9999Z");

const NAMES: Record<string, string> = {
  [KALYAN]: "Kalyan Steel Traders (demo)",
  [SURAT]: "Surat Textiles LLP (demo)",
  [DELHI]: "Delhi Office Supplies (demo)",
  [PUNE]: "Pune Packaging Co (demo)",
  [CHENNAI]: "Chennai Logistics (demo)",
  [ADVOCATE]: "A. Advocate (demo)",
};

interface FlatInv {
  inum: string; dt: string; val: number; txval: number; igst: number; cgst: number; sgst: number; cess: number;
  itcavl?: string; rsn?: string; rev?: string;
}

function inv(i: FlatInv) {
  return { inum: i.inum, typ: "R", dt: i.dt, val: i.val, pos: "27", rev: i.rev ?? "N", itcavl: i.itcavl ?? "Y", rsn: i.rsn ?? "", imsStatus: "N", txval: i.txval, igst: i.igst, cgst: i.cgst, sgst: i.sgst, cess: i.cess };
}

function supplier(ctin: string, invs: unknown[]) {
  return { ctin, trdnm: NAMES[ctin], supfildt: "10-12-2024", supprd: "112024", inv: invs };
}

export function sampleGstr2b() {
  return {
    chksum: "sample-demo-file",
    data: {
      gstin: RECIPIENT,
      rtnprd: "112024",
      version: "1.0",
      gendt: "14-12-2024",
      docdata: {
        b2b: [
          supplier(KALYAN, [
            inv({ inum: "KST/24-25/101", dt: "08-11-2024", val: 118000, txval: 100000, igst: 0, cgst: 9000, sgst: 9000, cess: 0 }),
            inv({ inum: "KST/24-25/110", dt: "12-11-2024", val: 70800, txval: 60000, igst: 0, cgst: 5400, sgst: 5400, cess: 0 }),
          ]),
          supplier(PUNE, [
            inv({ inum: "INV/45/24-25", dt: "09-11-2024", val: 59000, txval: 50000, igst: 0, cgst: 4500, sgst: 4500, cess: 0 }),
            inv({ inum: "PP/310", dt: "20-11-2024", val: 23600, txval: 20000, igst: 0, cgst: 1800, sgst: 1800, cess: 0 }),
            inv({ inum: "PP/412", dt: "22-11-2024", val: 11800, txval: 10000, igst: 0, cgst: 900, sgst: 900, cess: 0 }),
          ]),
          {
            // older GSTR-2B layout: amounts in items[] instead of on the invoice
            ctin: SURAT, trdnm: NAMES[SURAT], supfildt: "11-12-2024", supprd: "112024",
            inv: [
              { inum: "ST/889", typ: "R", dt: "05-11-2024", val: 235820, pos: "27", rev: "N", itcavl: "Y", rsn: "", diffprcnt: 1,
                items: [{ num: 1, rt: 18, txval: 100000, igst: 17910, cgst: 0, sgst: 0, cess: 0 }, { num: 2, rt: 18, txval: 100000, igst: 17910, cgst: 0, sgst: 0, cess: 0 }] },
            ],
          },
          supplier(CHENNAI, [
            inv({ inum: "CL/7788", dt: "14-11-2024", val: 35400, txval: 30000, igst: 5400, cgst: 0, sgst: 0, cess: 0 }),
            inv({ inum: "CL/7790", dt: "16-11-2024", val: 11800, txval: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0, itcavl: "N", rsn: "P" }),
          ]),
          supplier(ADVOCATE, [
            inv({ inum: "ADV/05", dt: "18-11-2024", val: 10000, txval: 10000, igst: 0, cgst: 900, sgst: 900, cess: 0, rev: "Y" }),
          ]),
        ],
        cdnr: [
          {
            ctin: SURAT, trdnm: NAMES[SURAT], supfildt: "11-12-2024", supprd: "112024",
            nt: [{ ntnum: "CN/12", typ: "C", suptyp: "R", dt: "25-11-2024", val: 11800, pos: "27", rev: "N", itcavl: "Y", rsn: "", txval: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0 }],
          },
          {
            ctin: DELHI, trdnm: NAMES[DELHI], supfildt: "12-12-2024", supprd: "112024",
            nt: [{ ntnum: "DOS/CN/4", typ: "C", suptyp: "R", dt: "28-11-2024", val: 5900, pos: "27", rev: "N", itcavl: "Y", rsn: "", txval: 5000, igst: 900, cgst: 0, sgst: 0, cess: 0 }],
          },
        ],
      },
    },
  };
}

export function samplePurchaseRegisterCsv(): string {
  const header = "Supplier GSTIN,Supplier Name,Invoice No,Invoice Date,Taxable Value,IGST,CGST,SGST,Cess,Invoice Value,Document Type";
  const r = (g: string, n: string, no: string, dt: string, tv: number, i: number, c: number, s: number, type = "Invoice") =>
    [g, `"${n}"`, no, dt, tv, i, c, s, 0, tv + i + c + s, type].join(",");
  return [
    header,
    // 1 exact match
    r(KALYAN, "Kalyan Steel Traders", "KST/24-25/101", "08-11-2024", 100000, 0, 9000, 9000),
    // 2 same invoice, number written differently in the books
    r(PUNE, "Pune Packaging Co", "INV-0045", "09/11/2024", 50000, 0, 4500, 4500),
    // 3 IGST differs by Rs 180
    r(SURAT, "Surat Textiles LLP", "ST/889", "2024-11-05", 200000, 36000, 0, 0),
    // 4 not in GSTR-2B
    r(DELHI, "Delhi Office Supplies", "DOS/2211", "10-11-2024", 40000, 7200, 0, 0),
    // 5 supplier GSTIN entered with the wrong state (same PAN)
    r(KALYAN_KA, "Kalyan Steel Traders", "KST/24-25/110", "12-11-2024", 60000, 0, 5400, 5400),
    // 6 credit note present on both sides
    r(SURAT, "Surat Textiles LLP", "CN/12", "25-11-2024", 10000, 1800, 0, 0, "Credit Note"),
    // 7 + 8 same invoice booked twice
    r(PUNE, "Pune Packaging Co", "PP/310", "20-11-2024", 20000, 0, 1800, 1800),
    r(PUNE, "Pune Packaging Co", "PP/310", "20-11-2024", 20000, 0, 1800, 1800),
    // 9 matches, but GSTR-2B says ITC is not available
    r(CHENNAI, "Chennai Logistics", "CL/7790", "16-11-2024", 10000, 1800, 0, 0),
    // 10 supplier GSTIN has a typo in the check character
    r(PUNE_TYPO, "Pune Packaging Co", "PP/412", "22-11-2024", 10000, 0, 900, 900),
  ].join("\n");
}

/** What the sample should produce (also asserted in the tests). */
export const SAMPLE_EXPECTED = {
  purchase_register_rows: 10,
  gstr2b_documents: 11,
  matched: 4,
  matched_with_difference: 1,
  probable_match: 1,
  gstin_mismatch: 2,
  in_books_not_in_2b: 1,
  in_2b_not_in_books: 2,
  possible_duplicates_in_books: 1,
  reverse_charge_in_2b_not_in_books: 1,
  itc_at_risk_total_rupees: 12780,
};

export const SAMPLE_GSTINS = { RECIPIENT, KALYAN, KALYAN_KA, SURAT, DELHI, PUNE, PUNE_TYPO, CHENNAI, ADVOCATE };
