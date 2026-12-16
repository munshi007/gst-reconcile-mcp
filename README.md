# GST Reconcile: GSTR-2B vs Purchase Register (India) — MCP server

Reconcile your purchase register against the **GSTR-2B JSON** from the GST portal, from inside Claude, ChatGPT or any MCP client. See which invoices match, which have amount differences, which are missing in GSTR-2B (supplier has not filed), and how much **input tax credit (ITC) is at risk**.

> Helper for the taxpayer or their CA. Not tax or legal advice.

## What it does

| Tool | What you get |
|---|---|
| `reconcile_gstr2b` | Full reconciliation: matched, matched-with-difference, probable matches (invoice number written differently), supplier GSTIN mismatches, in books but not in GSTR-2B, in GSTR-2B but not in books, duplicates, reverse-charge items. Rupee differences and a reason for each. |
| `supplier_followup` | One action list per supplier, ranked by ITC at risk, with a ready-to-copy message asking them to file or correct their GSTR-1. Also lists what to fix in your own books first. Drafts only: nothing is sent. |
| `itc_at_risk` | ITC in your books that GSTR-2B does not support, by supplier and by document, plus credit notes to reverse and ITC possibly unclaimed. |
| `check_gstin` | Offline GSTIN format and checksum check (catches most typos), with state, PAN and entity type. |
| `get_sample_data` | Fictional GSTR-2B JSON and purchase register CSV that exercise every case, so you can try it in 30 seconds. |

## Try it

Ask your assistant:

1. "Get the sample data and run reconcile_gstr2b on it."
2. Then with your own files: "Here is my GSTR-2B JSON and my purchase register for November. Reconcile them and tell me what ITC is at risk and what to chase suppliers for."

## Inputs

**GSTR-2B**: the JSON downloaded from the GST portal (Returns Dashboard → GSTR-2B → Download). Paste the contents. If the portal split a large return into several files, pass them as an array. Both the older (`items[]`) and the newer flat invoice layouts are read. Invoices (`b2b`, `b2ba`) and credit/debit notes (`cdnr`, `cdnra`) are reconciled. Imports (`impg`), ISD and e-commerce sections are counted and reported but not matched.

**Purchase register**: CSV text or JSON rows. Needed: *Supplier GSTIN*, *Invoice No*, *Taxable Value* (or *Invoice Value*), and at least one of *IGST / CGST / SGST / Cess*. Optional: Supplier Name, Invoice Date (DD-MM-YYYY), Invoice Value, Document Type (Invoice / Credit Note / Debit Note), Reverse Charge (Y/N). Column names are matched loosely, and title lines above the header are skipped, so Tally / Zoho Books / Busy / Excel exports usually work unchanged. Rows that cannot be read are skipped and **reported**, never silently dropped.

Options: `tolerance_rupees` (default 1, per field), `date_tolerance_days` (default 3), `max_rows` (rows listed per category, default 50), `include_matched`.

## How matching works

1. **Exact**: same supplier GSTIN + document type + invoice number after normalisation (case, separators and leading zeros ignored) within a compatible financial year. Amounts within tolerance → *matched*; otherwise → *matched with difference* with the fields that differ (taxable value, IGST/CGST/SGST/Cess, IGST-vs-CGST+SGST swap, date).
2. **Probable**: same GSTIN, number written differently (`INV-0045` vs `INV/45/24-25`), or number differs but date and amounts agree, or GSTR-2B shows an amendment of the number in your books. Amounts must agree.
3. **GSTIN mismatch**: same number and amounts under a different supplier GSTIN (typo, or same PAN registered in another state).
4. **Leftovers**: books only → *in books, not in GSTR-2B*; GSTR-2B only → *in GSTR-2B, not in books*. Reverse-charge rows are listed separately.

Credit notes only match credit notes. Extra rows with the same key are flagged as *possible duplicates*. Matching is deterministic and independent of row order. Date tolerance also works across a financial-year boundary (an invoice dated 31-Mar in the books and 01-Apr in GSTR-2B still pairs). A supplier-GSTIN pairing with a *different PAN* is accepted only when number, amounts and date all agree, and it is listed for review.

## ITC at risk

Per Section 16(2)(aa) CGST Act, ITC can be taken only on documents appearing in GSTR-2B. Counted as at risk: documents missing in GSTR-2B, duplicated entries, tax in the books higher than in GSTR-2B, and documents GSTR-2B marks as ITC not available (or rejected in IMS). Totals are shown per head (IGST/CGST/SGST/Cess) and per supplier.

Uncertain pairings (a different supplier GSTIN, an invoice number that differs, or tax booked under IGST where GSTR-2B shows CGST+SGST) are listed under `needs_review_not_in_total` and are **not** counted in the total, so you decide. If the total tax agrees but the head differs, no ITC is lost, but the books or invoice need correcting.

**Accounting-software tips**: Tally records purchase returns as "Debit Note" vouchers, while GSTR-2B shows them as the supplier's credit note; if you see credit notes unmatched, set those rows' Document Type to "Credit Note". Use a register for the same period as the GSTR-2B: invoices already claimed through earlier returns will otherwise show as "in books, not in GSTR-2B" (the tool warns when many rows are older than 3 months).

### Deadlines, payment reminder and bridge (in `itc_at_risk`)

- **`time_limits.sec_16_4_deadline_watch`**: documents whose ITC is not yet claimable (missing in GSTR-2B, or not booked) and whose last date to take ITC (30 November after the end of the invoice's financial year, Sec 16(4); 30-11-2021 for FY 2017-18 to 2020-21) has passed or is within 90 days. Set `as_of` (DD-MM-YYYY) to check against another date; the default is today.
- **`time_limits.rule_37_payment_check`**: invoices older than 180 days. Rule 37 requires ITC to be reversed if the supplier is unpaid after 180 days. Payment dates are not in your files, so this is a reminder to confirm payment, not a finding.
- **`itc_bridge`**: plain arithmetic from ITC in the books to ITC available in GSTR-2B (what is at risk, what is in GSTR-2B but not booked, credit notes) with any unexplained remainder shown. It is not a GSTR-3B figure.
- **Several months at once**: pass more than one GSTR-2B file (for example October and November) with the register. Documents are matched across all of them and each shows the period it appeared in, so an invoice the supplier filed late stops being reported as missing.

The deadline and 180-day rules are from the CGST Act and Rules as understood in December 2026 and have not been checked by a CA. They are stated in the output so you can verify them.

## Local mode (real files, nothing leaves your computer)

The hosted server works on pasted text, which is awkward for a full year's GSTR-2B. The same tools also run **locally over stdio**, where you give file paths instead of pasting. There is no size limit beyond 150 MB per file, and your tax data is read from your own disk and never sent anywhere.

```bash
git clone https://github.com/munshi007/gst-reconcile-mcp.git
cd gst-reconcile-mcp && npm ci && npm run build
```

Claude Desktop → Settings → Developer → Edit Config, add (use the real absolute path):

```json
{
  "mcpServers": {
    "gst-reconcile": {
      "command": "node",
      "args": ["/absolute/path/to/gst-reconcile-mcp/dist/stdio.js"]
    }
  }
}
```

Then ask: "Reconcile `~/Documents/gstr2b_012026.json` against `~/Documents/purchases_jan.csv`." In this mode `reconcile_gstr2b`, `itc_at_risk` and `supplier_followup` take `gstr2b_path` (one file, or several if the portal split it) and `purchase_register_path`. Only `.json`, `.csv`, `.tsv` and `.txt` files are read, and the tools are read-only: they never write, delete or upload anything. Excel (`.xlsx`) is not read yet; save the register as CSV first.

## Privacy

This section covers the hosted server; in local mode nothing leaves your computer at all.

Everything is processed in memory for the single request. Nothing is stored, no request data is logged, and error messages never echo your data. There is no connection to the GST portal and no credential is ever requested.

## Limits and honest caveats

- Tested against the GSTR-2B structure published in GSTN-payload schemas and API samples, and against 12 publicly available sample files from open-source projects (none is a verified portal download; most are hand-written or simulated). Files in other layouts, such as GSTR-2A or GSTR-1 style field names, are rejected or warned about instead of being read as zero tax. If your file fails to read, the error says what is missing.
- Amount tolerance applies per field; legitimate rounding on multi-line invoices may need a higher `tolerance_rupees`.
- Input size is capped (about 8 MB per file, 50,000 register rows, 100,000 GSTR-2B documents). Split by month for very large businesses. A 50,000-row reconciliation takes about a second or less.
- It does not decide ITC eligibility (blocked credits, partial reversals, time limits). That needs professional judgement.
- `check_gstin` validates format and checksum only; it does not confirm that a GSTIN is registered or active.

## Run locally

```bash
npm install
npm test          # unit, end-to-end and randomised ground-truth tests
npm run build && npm start   # serves POST /mcp and GET /health on $PORT (default 8080)
```

Connect an MCP client to `http://localhost:8080/mcp` (Streamable HTTP, stateless). The local stdio build is `npm run start:local` (see Local mode).

## Deploy on MCPize

```bash
npm i -g mcpize && mcpize login
mcpize doctor
mcpize deploy
mcpize publish
```

## License

MIT
