import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, isTrustedOrigin } from "../src/app.js";

let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let base: string;
beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
const post = (origin?: string) =>
  fetch(base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(origin ? { origin } : {}) },
    body: JSON.stringify(init),
  });

describe("Origin validation", () => {
  it("rejects an untrusted Origin with 403", async () => {
    for (const o of ["https://evil.example", "http://attacker.localhost.evil.com", "null", "not a url", "https://claude.ai.evil.com", "ftp://claude.ai"]) {
      expect((await post(o)).status, o).toBe(403);
    }
  });
  it("accepts no Origin (server-to-server) and trusted browser origins", async () => {
    expect((await post()).status).toBe(200);
    for (const o of ["https://claude.ai", "https://www.claude.ai", "http://localhost:6274", "http://127.0.0.1:3000", "https://mcpize.com", "https://chatgpt.com"]) {
      expect((await post(o)).status, o).toBe(200);
    }
  });
  it("does not affect /health", async () => {
    const r = await fetch(base + "/health", { headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(200);
  });
  it("matches whole host labels only", () => {
    expect(isTrustedOrigin("https://notclaude.ai")).toBe(false);
    expect(isTrustedOrigin("https://app.claude.ai")).toBe(true);
    expect(isTrustedOrigin("https://partner.example", ["partner.example"])).toBe(true);
  });
});
