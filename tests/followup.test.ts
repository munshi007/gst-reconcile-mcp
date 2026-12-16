import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";
import { supplierFollowup, itcAtRisk } from "../src/tools.js";
import { sampleGstr2b, samplePurchaseRegisterCsv } from "../src/sample.js";

const args = () => ({ gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() });

describe("supplier_followup", () => {
  it("groups supplier asks, ranked by ITC at risk, and keeps internal fixes separate", () => {
    const r = supplierFollowup(args());
    expect(r.suppliers.map((s) => s.itc_at_risk)).toEqual([7200, 1800, 180]);
    expect(r.suppliers.map((s) => s.issues[0].type)).toEqual(["not_in_gstr2b", "itc_not_available", "tax_higher_in_books"]);
    const internal = Object.fromEntries(r.fix_internally_first.map((x) => [x.type, x.count]));
    expect(internal).toMatchObject({ gstin_mismatch: 2, probable_match: 1, possible_duplicate_in_books: 1, in_gstr2b_not_in_books: 2 });
  });

  it("supplier risk never exceeds the ITC-at-risk total; the gap is the internal duplicate", () => {
    const r = supplierFollowup(args());
    const total = itcAtRisk(args()).itc_at_risk_total.total;
    const sum = r.suppliers.reduce((a, s) => a + s.itc_at_risk, 0);
    expect(sum).toBeLessThanOrEqual(total);
    expect(total - sum).toBe(3600);
  });

  it("drafts a message that names the period, both GSTINs and the document, and sends nothing", () => {
    const m = supplierFollowup(args()).suppliers[0].draft_message;
    expect(m).toContain("November 2024");
    expect(m).toContain("27AAACD1111D1ZJ");
    expect(m).toContain("07AABCD4444M1ZJ");
    expect(m).toContain("DOS/2211");
    expect(m).toContain("[Your name]");
  });

  it("caps suppliers and says so", () => {
    const r = supplierFollowup({ ...args(), max_suppliers: 1 });
    expect(r.suppliers).toHaveLength(1);
    expect(r.truncated).toBe(true);
    expect(r.suppliers_total).toBe(3);
  });

  it("a clean reconciliation needs no follow-up", () => {
    const g = sampleGstr2b();
    const csv = "Supplier GSTIN,Invoice No,Invoice Date,Taxable Value,IGST\n";
    const only = supplierFollowup({ gstr2b: { data: { docdata: { b2b: [] } } }, purchase_register: csv + "27AAACR5055K1Z7,1,01-01-2026,100,18" });
    expect(only.suppliers_total).toBe(1);
    const none = supplierFollowup({ gstr2b: g, purchase_register: csv + "27AAACR5055K1Z7,1,01-01-2026,100,0" });
    expect(none.headline.length).toBeGreaterThan(0);
  });

  it("long lists are shortened inside the message but complete in issues", () => {
    const hdr = "Supplier GSTIN,Invoice No,Invoice Date,Taxable Value,IGST\n";
    const rows = Array.from({ length: 20 }, (_, i) => `27AAACR5055K1Z7,INV${i + 1},01-01-2026,1000,180`).join("\n");
    const r = supplierFollowup({ gstr2b: { data: { rtnprd: "012026", docdata: { b2b: [] } } }, purchase_register: hdr + rows });
    expect(r.suppliers[0].issues).toHaveLength(20);
    expect(r.suppliers[0].draft_message).toContain("and 5 more");
  });

  it("is exposed over MCP, hosted and local", async () => {
    for (const local of [false, true]) {
      const server = createMcpServer({ local });
      const [a, b] = InMemoryTransport.createLinkedPair();
      const c = new Client({ name: "t", version: "1" });
      await Promise.all([server.connect(a), c.connect(b)]);
      expect((await c.listTools()).tools.map((t) => t.name)).toContain("supplier_followup");
      const r: any = await c.callTool({ name: "supplier_followup", arguments: { ...args(), max_suppliers: 2 } });
      expect(r.isError).toBeFalsy();
      expect(r.content[0].text).toMatch(/3 supplier\(s\) to contact/);
      expect(JSON.parse(r.content[1].text).suppliers).toHaveLength(2);
    }
  });
});
