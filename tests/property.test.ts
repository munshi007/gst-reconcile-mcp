import { describe, expect, it } from "vitest";
import { makeGstin } from "../src/lib/gstin.js";
import { reconcileGstr2b } from "../src/tools.js";

/** Deterministic PRNG so failures are reproducible. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PAN_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

type Fate = "exact" | "only_books" | "only_2b" | "amount_diff" | "format_variant" | "credit_note";

function scenario(seed: number, nInvoices: number) {
  const rnd = mulberry32(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const suppliers = Array.from({ length: 12 }, (_, i) => {
    const pan = Array.from({ length: 5 }, () => pick([...PAN_LETTERS])).join("") + String(1000 + Math.floor(rnd() * 8999)) + pick([...PAN_LETTERS]);
    return makeGstin(pick(["27", "24", "07", "29", "33", "09"]), pan, String(1 + (i % 9)));
  });
  // PAN collisions between generated suppliers would make "same PAN" pairings legitimate; avoid them
  expect(new Set(suppliers.map((g) => g.slice(0, 12))).size).toBe(suppliers.length);

  const booksRows: string[] = ["Supplier GSTIN,Invoice No,Invoice Date,Taxable Value,IGST,CGST,SGST,Document Type"];
  const invs = new Map<string, unknown[]>();
  const notes = new Map<string, unknown[]>();
  const expected = { exact: 0, only_books: 0, only_2b: 0, amount_diff: 0, format_variant: 0, credit_note: 0 };
  let expectedRiskPaise = 0;

  const fates: Fate[] = ["exact", "exact", "exact", "exact", "exact", "exact", "only_books", "only_2b", "amount_diff", "format_variant", "credit_note"];
  for (let i = 1; i <= nInvoices; i++) {
    const g = pick(suppliers);
    const fate = pick(fates);
    expected[fate]++;
    const taxableRs = (1 + Math.floor(rnd() * 9000)) * 100 + i * 100000; // unique, multiple of 100 so 18% splits evenly
    const interstate = rnd() < 0.4;
    const taxRs = taxableRs * 0.18;
    const day = String(1 + Math.floor(rnd() * 28)).padStart(2, "0");
    const date = `${day}-11-2024`;
    const igst = interstate ? taxRs : 0;
    const half = interstate ? 0 : taxRs / 2;
    const base = { dt: date, val: taxableRs + taxRs, txval: taxableRs, igst, cgst: half, sgst: half, cess: 0, rev: "N", itcavl: "Y", rsn: "" };

    // format_variant: books "Q-00012" and GSTR-2B "Q/12/24-25" are the same invoice; they only agree after
    // financial-year tags and zero padding are removed
    const noBooks = fate === "format_variant" ? `Q-${String(i).padStart(5, "0")}` : `Q${i}`;
    const fixedNo2b = fate === "format_variant" ? `Q/${i}/24-25` : `Q${i}`;

    const bookRow = (type: string, tv: number, ig: number, cg: number, sg: number, num: string) =>
      `${g},${num},${date},${tv},${ig},${cg},${sg},${type}`;

    const push2b = (num: string, extra: object = {}) => {
      if (fate === "credit_note") return;
      const arr = invs.get(g) ?? [];
      arr.push({ inum: num, typ: "R", ...base, ...extra });
      invs.set(g, arr);
    };

    switch (fate) {
      case "exact":
        booksRows.push(bookRow("Invoice", taxableRs, igst, half, half, `Q${i}`));
        push2b(`Q${i}`);
        break;
      case "only_books":
        booksRows.push(bookRow("Invoice", taxableRs, igst, half, half, `Q${i}`));
        expectedRiskPaise += Math.round((igst + 2 * half) * 100);
        break;
      case "only_2b":
        push2b(`Q${i}`);
        break;
      case "amount_diff": {
        // books claims Rs 500 more IGST/CGST than GSTR-2B
        const extra = 500;
        const bIgst = interstate ? igst + extra : 0;
        const bCgst = interstate ? 0 : half + extra;
        booksRows.push(bookRow("Invoice", taxableRs, bIgst, bCgst, half, `Q${i}`));
        push2b(`Q${i}`);
        expectedRiskPaise += extra * 100;
        break;
      }
      case "format_variant":
        booksRows.push(bookRow("Invoice", taxableRs, igst, half, half, noBooks));
        push2b(fixedNo2b);
        break;
      case "credit_note": {
        booksRows.push(bookRow("Credit Note", taxableRs, igst, half, half, `CN${i}`));
        const arr = notes.get(g) ?? [];
        arr.push({ ntnum: `CN${i}`, typ: "C", suptyp: "R", ...base });
        notes.set(g, arr);
        break;
      }
    }
  }
  const b2b = [...invs].map(([ctin, inv]) => ({ ctin, trdnm: "S", inv }));
  const cdnr = [...notes].map(([ctin, nt]) => ({ ctin, trdnm: "S", nt }));
  const gstr2b = { data: { gstin: makeGstin("27", "AAACD1111D"), rtnprd: "112024", docdata: { b2b, cdnr } } };
  return { csv: booksRows.join("\n"), gstr2b, expected, expectedRiskPaise };
}

describe("randomised reconciliation with known ground truth", () => {
  for (const seed of [1, 2, 3, 42, 2024]) {
    it(`seed ${seed}: counts and ITC at risk match the constructed truth`, () => {
      const s = scenario(seed, 400);
      const r = reconcileGstr2b({ gstr2b: s.gstr2b, purchase_register: s.csv, max_rows: 500 });
      const sum = r.summary;
      expect(sum.matched.count).toBe(s.expected.exact + s.expected.credit_note);
      expect(sum.matched_with_difference.count).toBe(s.expected.amount_diff);
      expect(sum.probable_match.count).toBe(s.expected.format_variant);
      expect(sum.in_books_not_in_2b.count).toBe(s.expected.only_books);
      expect(sum.in_2b_not_in_books.count).toBe(s.expected.only_2b);
      expect(sum.gstin_mismatch.count).toBe(0);
      expect(sum.possible_duplicates_in_books.count).toBe(0);
      expect(sum.possible_duplicates_in_2b.count).toBe(0);
      expect(sum.itc_at_risk.total).toBeCloseTo(s.expectedRiskPaise / 100, 2);
    });
  }

  it("is deterministic: same input twice gives byte-identical output", () => {
    const s = scenario(7, 200);
    const a = JSON.stringify(reconcileGstr2b({ gstr2b: s.gstr2b, purchase_register: s.csv }));
    const b = JSON.stringify(reconcileGstr2b({ gstr2b: s.gstr2b, purchase_register: s.csv }));
    expect(a).toBe(b);
  });

  it("is order-independent: shuffling the register rows does not change the counts", () => {
    const s = scenario(11, 300);
    const [head, ...rows] = s.csv.split("\n");
    const rnd = mulberry32(5);
    const shuffled = [...rows].sort(() => rnd() - 0.5);
    const a = reconcileGstr2b({ gstr2b: s.gstr2b, purchase_register: s.csv }).summary;
    const b = reconcileGstr2b({ gstr2b: s.gstr2b, purchase_register: [head, ...shuffled].join("\n") }).summary;
    for (const k of ["matched", "matched_with_difference", "probable_match", "in_books_not_in_2b", "in_2b_not_in_books"] as const) {
      expect(b[k].count, k).toBe(a[k].count);
    }
    expect(b.itc_at_risk.total).toBe(a.itc_at_risk.total);
  });
});
