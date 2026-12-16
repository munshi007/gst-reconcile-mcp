export type Kind = "INV" | "CN" | "DN";

/** One invoice / credit note / debit note from either side. Amounts are integer paise, absolute values. */
export interface Doc {
  src: "books" | "2b";
  /** Row number in the purchase register (1 = first data row) or a section reference for GSTR-2B */
  ref: string;
  section?: string;
  /** GSTR-2B only: return period (MMYYYY) of the file this document came from */
  period?: string;
  gstin: string;
  name?: string;
  docNo: string;
  kind: Kind;
  dateIso?: string;
  fy?: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  value?: number;
  /** reverse charge */
  rcm?: boolean;
  /** GSTR-2B only */
  itcavl?: string;
  rsn?: string;
  ims?: string;
  amendedFromNo?: string;
  amendedFromDate?: string;
}

export const taxOf = (d: Pick<Doc, "igst" | "cgst" | "sgst" | "cess">): number =>
  d.igst + d.cgst + d.sgst + d.cess;

export interface ParseResult {
  docs: Doc[];
  warnings: string[];
  skippedRows: number;
}

export interface Gstr2bMeta {
  recipientGstin?: string;
  returnPeriod?: string;
  generatedOn?: string;
  version?: string;
}

export interface Gstr2bParseResult extends ParseResult {
  meta: Gstr2bMeta;
  /** sections that exist in the file but are not matched against the purchase register */
  notReconciled: Record<string, number>;
}
