import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkGstins, getSampleData, itcAtRisk, ParseError, reconcileGstr2b } from "./tools.js";

const VERSION = "1.0.0";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const textOrJson = z.union([z.string(), z.array(z.unknown()), z.record(z.string(), z.unknown())]);

const reconInputs = {
  gstr2b: textOrJson.describe(
    "The GSTR-2B JSON file downloaded from the GST portal (Returns Dashboard > GSTR-2B > Download), pasted as text or passed as an object. If the portal split a large return into several files, pass them as an array.",
  ),
  purchase_register: textOrJson.describe(
    "Your purchase register for the same period: CSV text (first row = headers) or a JSON array of row objects. Needs Supplier GSTIN, Invoice No, Taxable Value and at least one of IGST/CGST/SGST/Cess. Header names are matched loosely. Call get_sample_data for an example.",
  ),
  tolerance_rupees: z.number().min(0).max(100).optional().describe("Amount difference per field treated as a match, in rupees (default 1)."),
  date_tolerance_days: z.number().min(0).max(365).optional().describe("Invoice date difference in days treated as a match (default 3)."),
  max_rows: z.number().int().min(1).max(500).optional().describe("Maximum rows listed per category (default 50). Counts and totals always cover everything."),
};

function ok(payload: unknown, headline?: string) {
  const content: Array<{ type: "text"; text: string }> = [];
  if (headline) content.push({ type: "text", text: headline });
  content.push({ type: "text", text: JSON.stringify(payload) });
  return { content };
}

function fail(e: unknown) {
  if (e instanceof ParseError) {
    return { isError: true, content: [{ type: "text" as const, text: e.message }] };
  }
  // Never echo user data or stack traces back; the inputs are confidential tax records.
  return { isError: true, content: [{ type: "text" as const, text: "Internal error while processing the files. Please check the input format and try again." }] };
}

// Build a FRESH MCP server per request: in stateless streamable-HTTP mode a server instance can be
// connected to only one transport (see the MCPize template notes).
export function createMcpServer(): McpServer {
  const server = new McpServer({ name: "gst-reconcile", version: VERSION });

  server.registerTool(
    "reconcile_gstr2b",
    {
      title: "Reconcile GSTR-2B with purchase register",
      description:
        "India GST: match your purchase register against the GSTR-2B JSON from the GST portal. Finds matched invoices, invoices with amount differences, probable matches (invoice number written differently), supplier GSTIN mismatches, invoices in books but missing in GSTR-2B (supplier has not filed), invoices in GSTR-2B but missing in books, duplicate entries, and reverse-charge items, with rupee differences and reasons. Handles invoices and credit/debit notes. Input is pasted text; nothing is stored. Indicative output, not tax advice.",
      inputSchema: {
        ...reconInputs,
        include_matched: z.boolean().optional().describe("Also list the fully matched documents (default false: only counted)."),
      },
      annotations: { title: "Reconcile GSTR-2B with purchase register", ...READ_ONLY },
    },
    async (args) => {
      try {
        const r = reconcileGstr2b(args);
        return ok(r, r.headline);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "itc_at_risk",
    {
      title: "ITC at risk (books vs GSTR-2B)",
      description:
        "India GST: how much input tax credit (IGST/CGST/SGST/Cess) in your purchase register is not supported by GSTR-2B, listed by supplier and by document, with the reason (missing in GSTR-2B, duplicate, tax higher than GSTR-2B, or ITC marked not available). Also lists credit notes in GSTR-2B not in your books (reversal may be needed) and GSTR-2B documents not in your books (ITC possibly unclaimed). Same inputs as reconcile_gstr2b. Indicative output, not tax advice.",
      inputSchema: reconInputs,
      annotations: { title: "ITC at risk (books vs GSTR-2B)", ...READ_ONLY },
    },
    async (args) => {
      try {
        const r = itcAtRisk(args);
        return ok(r, r.headline);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_gstin",
    {
      title: "Check GSTIN format and checksum",
      description:
        "Validate one or more Indian GSTINs offline: 15-character format, checksum (catches most typos), state, PAN and entity type. Does not confirm the taxpayer is registered or active.",
      inputSchema: {
        gstin: z
          .union([z.string(), z.array(z.string())])
          .describe("A GSTIN, several separated by spaces/commas, or an array (up to 200)."),
      },
      annotations: { title: "Check GSTIN format and checksum", ...READ_ONLY },
    },
    async ({ gstin }) => {
      try {
        return ok(checkGstins(gstin));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_sample_data",
    {
      title: "Get fictional sample data",
      description:
        "Returns a fictional GSTR-2B JSON and a matching purchase register CSV that exercise every reconciliation case, plus the expected result. Use it to try reconcile_gstr2b or itc_at_risk, or to see the purchase-register column layout.",
      inputSchema: {},
      annotations: { title: "Get fictional sample data", ...READ_ONLY },
    },
    async () => ok(getSampleData()),
  );

  return server;
}
