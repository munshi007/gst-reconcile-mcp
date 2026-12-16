# MCPize listing copy (paste into `mcpize publish` / the dashboard)

**Name (search-friendly, says what it does):**
GST Reconcile: GSTR-2B vs Purchase Register (India) MCP

**Category:** Finance  (no Accounting category exists; Finance is the closest)

**Tags (3-5):** GST, GSTR-2B, ITC, India accounting, reconciliation

**Short description (one line):**
Match your purchase register to GSTR-2B and see exactly how much input tax credit is at risk.

**Description (Problem > Solution > Benefits):**
Every month, businesses and their CAs spend hours matching the purchase register against GSTR-2B to find invoices suppliers have not filed, typos in GSTINs and invoice numbers, and credit that cannot be claimed.

Give Claude your GSTR-2B JSON (from the GST portal) and your purchase register (CSV from Tally, Zoho Books, Busy or Excel) and ask for a reconciliation. You get:
- matched invoices, amount differences with the reason, probable matches (invoice number written differently), GSTIN mismatches, duplicates, credit notes and reverse-charge items
- ITC at risk in rupees, by supplier and by document
- a follow-up list per supplier, ranked by ITC at risk, with a ready-to-copy message asking them to file or correct their GSTR-1
- a deadline watch for invoices near or past the Sec 16(4) cut-off, and a reminder for invoices older than 180 days
- an ITC bridge from your books to GSTR-2B, with anything unexplained shown
- several months of GSTR-2B at once, so a late-filed invoice stops showing as missing

Nothing is stored and no GST portal login is needed. Real files too big to paste can be reconciled on your own computer with the local mode in the GitHub repo. Try it first with get_sample_data (fictional data). Indicative help for you or your CA, not tax advice; the deadline and payment rules should be confirmed with a CA.

**Tools (5):** reconcile_gstr2b, itc_at_risk, supplier_followup, check_gstin, get_sample_data

**Pricing idea (set in the dashboard; unverified demand, adjust after feedback):**
- Free: 50 calls/month (enough to try the sample and one real month)
- Pro: Rs-equivalent about $9/month, 1,000 calls  (MCPize's own guide suggests $9-19 for developer tools and $29-99 for business integrations)
Offer a free tier and keep the first listing simple.

**Demo clip (10-20 s, MCPize recommends showing it working inside Claude):**
1. Ask: "Get the sample data and reconcile it."
2. Show the headline (4 matched, 1 difference, 1 probable, 2 GSTIN mismatches, 1 missing in 2B ...).
3. Ask: "What ITC is at risk and which supplier should I chase first?"

**Source code (add to listing links):** https://github.com/munshi007/gst-reconcile-mcp (MIT)

**Do before publishing:** run `mcpize doctor`, deploy, then check the free grader at https://mcpize.com/check (aim for grade B+ for the Verified badge), confirm the 80/20 split and payout method for your country in the dashboard.
