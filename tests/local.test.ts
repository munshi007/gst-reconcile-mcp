import { mkdtempSync, writeFileSync, symlinkSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createMcpServer } from "../src/server.js";
import { sampleGstr2b, samplePurchaseRegisterCsv } from "../src/sample.js";

let dir: string;
let gstr: string;
let books: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gstr-local-"));
  gstr = join(dir, "returns_012026.json");
  books = join(dir, "purchases.csv");
  writeFileSync(gstr, JSON.stringify(sampleGstr2b()));
  writeFileSync(books, "﻿" + samplePurchaseRegisterCsv());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function connect(local: boolean) {
  const server = createMcpServer({ local });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const text = (r: any) => r.content.map((c: any) => c.text).join("\n");

describe("local file mode", () => {
  it("reads both files from disk and gives the same headline as pasted data", async () => {
    const c = await connect(true);
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: gstr, purchase_register_path: books } });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("ITC at risk: Rs 12,780.00");
  });

  it("itc_at_risk works with paths too", async () => {
    const c = await connect(true);
    const r: any = await c.callTool({ name: "itc_at_risk", arguments: { gstr2b_path: [gstr], purchase_register_path: books } });
    expect(text(r)).toContain("Rs 12,780.00");
  });

  it("hosted mode does not offer path inputs", async () => {
    const c = await connect(false);
    const tools = (await c.listTools()).tools;
    const t: any = tools.find((x) => x.name === "reconcile_gstr2b");
    expect(Object.keys(t.inputSchema.properties)).not.toContain("gstr2b_path");
    expect(t.inputSchema.required).toContain("gstr2b");
    // and a smuggled path argument is not read
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: gstr, purchase_register_path: books } as any });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain("Rs");
  });

  it("local mode lists path inputs and does not require inline data", async () => {
    const c = await connect(true);
    const t: any = (await c.listTools()).tools.find((x) => x.name === "reconcile_gstr2b");
    expect(Object.keys(t.inputSchema.properties)).toEqual(expect.arrayContaining(["gstr2b_path", "purchase_register_path"]));
    expect(t.inputSchema.required ?? []).not.toContain("gstr2b");
  });

  it("refuses file types it should not read and does not leak contents", async () => {
    const secret = join(dir, "notes.pem");
    writeFileSync(secret, "TOP-SECRET-CONTENT");
    const c = await connect(true);
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: secret, purchase_register_path: books } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/only \.json, \.csv/);
    expect(text(r)).not.toContain("TOP-SECRET");
  });

  it("refuses a symlink named .json that points at another file type", async () => {
    const target = join(dir, "id_rsa");
    writeFileSync(target, "PRIVATE-KEY-DATA");
    const link = join(dir, "innocent.json");
    symlinkSync(target, link);
    const c = await connect(true);
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: link, purchase_register_path: books } });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain("PRIVATE-KEY");
  });

  it("a .json file that is not GSTR-2B gives a parse error without echoing its content", async () => {
    const other = join(dir, "other.json");
    writeFileSync(other, '{"password":"hunter2-not-gst"}');
    const c = await connect(true);
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: other, purchase_register_path: books } });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain("hunter2");
  });

  it("missing file and no input give clear messages", async () => {
    const c = await connect(true);
    const a: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: join(dir, "nope.json"), purchase_register_path: books } });
    expect(text(a)).toMatch(/file not found/);
    const b: any = await c.callTool({ name: "reconcile_gstr2b", arguments: {} });
    expect(text(b)).toMatch(/gstr2b_path/);
  });

  it("files above the hosted 8 MB cap are accepted locally", async () => {
    const big = join(dir, "big.csv");
    const header = "Supplier GSTIN,Invoice No,Invoice Date,Taxable Value,IGST\n";
    const rows: string[] = [];
    for (let i = 0; i < 120_000; i++) rows.push(`27AAACR5055K1Z7,INV${i},01-01-2026,100,18`);
    writeFileSync(big, header + rows.join("\n"));
    const c = await connect(true);
    const r: any = await c.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b_path: gstr, purchase_register_path: big } });
    // size guard passed; the 50,000-row register cap is a separate, deliberate limit
    expect(text(r)).not.toMatch(/larger than 8 MB/);
  });
});

describe("stdio entry point (compiled)", () => {
  const entry = resolve(__dirname, "../dist/stdio.js");
  it.skipIf(!existsSync(entry))("speaks MCP over stdio and reconciles files", async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry] });
    const client = new Client({ name: "t", version: "1" });
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(["check_gstin", "get_sample_data", "itc_at_risk", "reconcile_gstr2b", "supplier_followup"]);
    const r: any = await client.callTool({ name: "itc_at_risk", arguments: { gstr2b_path: gstr, purchase_register_path: books } });
    expect(text(r)).toContain("Rs 12,780.00");
    await client.close();
  });
});
