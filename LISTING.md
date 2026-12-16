# MCPize listing copy (paste into `mcpize publish` / the dashboard)

**Name (search-friendly, says what it does):**
GST Reconcile: GSTR-2B vs Purchase Register (India) MCP

**Category:** Finance  (no Accounting category exists; Finance is the closest)

**Tags (3-5):** GST, GSTR-2B, ITC, India accounting, reconciliation

**Short description (one line):**
Match your purchase register to GSTR-2B and see exactly how much input tax credit is at risk.

**Description (Problem > Solution > Benefits):**
Every month accountants spend hours matching the purchase register with GSTR-2B to find invoices suppliers have not filed, typos in GSTINs and invoice numbers, and credit that cannot be claimed.
Paste your GSTR-2B JSON and your purchase register (CSV from Tally, Zoho Books, Busy or Excel) into Claude and ask for a reconciliation. You get matched invoices, amount differences with the reason, probable matches, GSTIN mismatches, duplicates and the ITC at risk by supplier, with a list of what to chase.
Nothing is stored. No GST portal login or credentials needed. Indicative help for you or your CA, not tax advice.

**Tools (5):** reconcile_gstr2b, itc_at_risk, supplier_followup, check_gstin, get_sample_data

**Pricing idea (set in the dashboard; unverified demand, adjust after feedback):**
- Free: 50 calls/month (enough to try the sample and one real month)
- Pro: Rs-equivalent about $9/month, 1,000 calls  (MCPize's own guide suggests $9-19 for developer tools and $29-99 for business integrations)
Offer a free tier and keep the first listing simple.

**Demo clip (10-20 s, MCPize recommends showing it working inside Claude):**
1. Ask: "Get the sample data and reconcile it."
2. Show the headline (4 matched, 1 difference, 1 probable, 2 GSTIN mismatches, 1 missing in 2B ...).
3. Ask: "What ITC is at risk and which supplier should I chase first?"

**Do before publishing:** run `mcpize doctor`, deploy, then check the free grader at https://mcpize.com/check (aim for grade B+ for the Verified badge), confirm the 80/20 split and payout method for your country in the dashboard.
