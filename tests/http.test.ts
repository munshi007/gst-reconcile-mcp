import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { sampleGstr2b, samplePurchaseRegisterCsv } from "../src/sample.js";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function connect(): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
}

const text = (r: { content?: unknown }) => (r.content as Array<{ type: string; text: string }>).map((c) => c.text).join("\n");

describe("HTTP server", () => {
  it("serves /health", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "healthy" });
  });

  it("lists exactly the five tools with read-only annotations and schemas", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["check_gstin", "get_sample_data", "itc_at_risk", "reconcile_gstr2b", "supplier_followup"]);
    for (const t of tools) {
      expect(t.description && t.description.length).toBeGreaterThan(40);
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
      expect(t.inputSchema.type).toBe("object");
    }
    expect(tools.find((t) => t.name === "reconcile_gstr2b")?.inputSchema.required).toEqual(["gstr2b", "purchase_register"]);
    await client.close();
  });

  it("runs reconcile_gstr2b end to end with the sample data", async () => {
    const client = await connect();
    const r = await client.callTool({
      name: "reconcile_gstr2b",
      arguments: { gstr2b: JSON.stringify(sampleGstr2b()), purchase_register: samplePurchaseRegisterCsv() },
    });
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out).toMatch(/10 purchase-register rows vs 11 GSTR-2B documents/);
    const json = JSON.parse((r.content as Array<{ text: string }>)[1].text);
    expect(json.summary.itc_at_risk.total).toBe(12780);
    await client.close();
  });

  it("runs itc_at_risk, check_gstin and get_sample_data", async () => {
    const client = await connect();
    const itc = await client.callTool({ name: "itc_at_risk", arguments: { gstr2b: sampleGstr2b(), purchase_register: samplePurchaseRegisterCsv() } });
    expect(JSON.parse((itc.content as Array<{ text: string }>)[1].text).itc_at_risk_total.total).toBe(12780);
    const g = await client.callTool({ name: "check_gstin", arguments: { gstin: "24AACFI9070L1Z5 24AACFI9070L1Z4" } });
    expect(JSON.parse(text(g)).results.map((x: { valid: boolean }) => x.valid)).toEqual([true, false]);
    const s = await client.callTool({ name: "get_sample_data", arguments: {} });
    expect(JSON.parse(text(s)).purchase_register_csv).toContain("Supplier GSTIN");
    await client.close();
  });

  it("returns a clear tool error (not a crash) for bad input, and never echoes the input", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b: "{not json SECRET-TOKEN-123", purchase_register: samplePurchaseRegisterCsv() } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/valid JSON/);
    expect(text(r)).not.toContain("SECRET-TOKEN-123");
    const r2 = await client.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b: JSON.stringify(sampleGstr2b()), purchase_register: "Name,Amount\nx,1" } });
    expect(r2.isError).toBe(true);
    expect(text(r2)).toMatch(/header row/);
    await client.close();
  });

  it("rejects schema-invalid arguments through the protocol", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "reconcile_gstr2b", arguments: { gstr2b: "{}", purchase_register: "x", tolerance_rupees: 5000 } }).catch((e) => e);
    const failed = r instanceof Error || (r as { isError?: boolean }).isError === true;
    expect(failed).toBe(true);
    await client.close();
  });

  it("handles repeated and concurrent requests (stateless: fresh server per request)", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const c = await connect();
        const r = await c.callTool({ name: "check_gstin", arguments: { gstin: "27AAGCG4576J1Z6" } });
        await c.close();
        return r.isError;
      }),
    );
    expect(results.every((x) => !x)).toBe(true);
  });

  it("returns JSON errors for malformed bodies and disallowed methods", async () => {
    const bad = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{oops" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe(-32700);
    const get = await fetch(`${base}/mcp`);
    expect(get.status).toBe(405);
    const del = await fetch(`${base}/mcp`, { method: "DELETE" });
    expect(del.status).toBe(405);
    const big = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x: "a".repeat(13_000_000) }) });
    expect(big.status).toBe(413);
  });
});
