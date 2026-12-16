import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readLocalFile, LOCAL_MAX_BYTES } from "./local-files.js";
import { checkGstins, getSampleData, itcAtRisk, supplierFollowup, ParseError, reconcileGstr2b } from "./tools.js";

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
  as_of: z.string().max(32).optional().describe("Date to treat as today for deadline checks (DD-MM-YYYY). Default: the current date."),
  max_rows: z.number().int().min(1).max(500).optional().describe("Maximum rows listed per category (default 50). Counts and totals always cover everything."),
};

const localInputs = {
  gstr2b_path: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .describe("Path of the GSTR-2B .json file on this computer (several paths if the portal split it). Use this instead of `gstr2b` for real files."),
  purchase_register_path: z
    .string()
    .optional()
    .describe("Path of the purchase register .csv file on this computer (export from Tally, Zoho, Busy or Excel as CSV). Use this instead of `purchase_register`."),
};

/** Resolve inline-or-path inputs. Local mode only. */
function resolveLocal(args: Record<string, unknown>) {
  const { gstr2b_path, purchase_register_path, ...rest } = args as { gstr2b_path?: string | string[]; purchase_register_path?: string } & Record<string, unknown>;
  let gstr2b = rest.gstr2b;
  if (gstr2b === undefined) {
    if (gstr2b_path === undefined) throw new ParseError("Give gstr2b_path (the GSTR-2B .json file) or paste the JSON as gstr2b.");
    const paths = Array.isArray(gstr2b_path) ? gstr2b_path : [gstr2b_path];
    if (paths.length === 0 || paths.length > 50) throw new ParseError("gstr2b_path: give between 1 and 50 files.");
    const texts = paths.map((x) => readLocalFile(x, "gstr2b_path"));
    gstr2b = texts.length === 1 ? texts[0] : texts;
  }
  let purchase_register = rest.purchase_register;
  if (purchase_register === undefined) {
    if (purchase_register_path === undefined) throw new ParseError("Give purchase_register_path (the .csv file) or paste the register as purchase_register.");
    purchase_register = readLocalFile(purchase_register_path, "purchase_register_path");
  }
  return { ...rest, gstr2b, purchase_register, max_input_chars: LOCAL_MAX_BYTES } as Parameters<typeof reconcileGstr2b>[0];
}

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
export interface ServerOptions {
  /** true = stdio/desktop mode: tools can read files by path from this computer. Never set by the hosted server. */
  local?: boolean;
}

export function createMcpServer(opts: ServerOptions = {}): McpServer {
  const local = opts.local === true;
  const prep = (args: unknown) => (local ? resolveLocal(args as Record<string, unknown>) : (args as Parameters<typeof reconcileGstr2b>[0]));
  // in local mode the inline inputs become optional and the *_path inputs are added; the cast keeps handler types simple
  const inputs = (local
    ? { ...reconInputs, gstr2b: reconInputs.gstr2b.optional(), purchase_register: reconInputs.purchase_register.optional(), ...localInputs }
    : reconInputs) as typeof reconInputs;
  const server = new McpServer({ name: "gst-reconcile", version: VERSION });

  server.registerTool(
    "reconcile_gstr2b",
    {
      title: "Reconcile GSTR-2B with purchase register",
      description:
        `India GST: match your purchase register against the GSTR-2B JSON from the GST portal. Finds matched invoices, invoices with amount differences, probable matches (invoice number written differently), supplier GSTIN mismatches, invoices in books but missing in GSTR-2B (supplier has not filed), invoices in GSTR-2B but missing in books, duplicate entries, and reverse-charge items, with rupee differences and reasons. Handles invoices and credit/debit notes. Input is pasted text${local ? " or file paths on this computer" : ""}; nothing is stored. Indicative output, not tax advice.`,
      inputSchema: {
        ...inputs,
        include_matched: z.boolean().optional().describe("Also list the fully matched documents (default false: only counted)."),
      },
      annotations: { title: "Reconcile GSTR-2B with purchase register", ...READ_ONLY },
    },
    async (args) => {
      try {
        const r = reconcileGstr2b(prep(args));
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
      inputSchema: inputs,
      annotations: { title: "ITC at risk (books vs GSTR-2B)", ...READ_ONLY },
    },
    async (args) => {
      try {
        const r = itcAtRisk(prep(args));
        return ok(r, r.headline);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "supplier_followup",
    {
      title: "Supplier follow-up list and draft messages",
      description:
        "India GST: after reconciling, get one action list per supplier, ranked by ITC at risk, with a ready-to-copy message asking each supplier to file or correct their GSTR-1 (documents missing from GSTR-2B, tax higher in your books than in GSTR-2B, or ITC marked not available). Also lists what to fix in your own books first (GSTIN typos, duplicates, invoice-number formats). Nothing is sent; the messages are drafts. Same inputs as reconcile_gstr2b. Indicative output, not tax advice.",
      inputSchema: {
        ...inputs,
        max_suppliers: z.number().int().min(1).max(200).optional().describe("Maximum suppliers to draft messages for (default 25, highest ITC at risk first)."),
      },
      annotations: { title: "Supplier follow-up list and draft messages", ...READ_ONLY },
    },
    async (args) => {
      try {
        const r = supplierFollowup({ ...(prep(args) as object), max_suppliers: (args as { max_suppliers?: number }).max_suppliers } as Parameters<typeof supplierFollowup>[0]);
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
