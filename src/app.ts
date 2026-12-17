import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { createMcpServer } from "./server.js";

// Privacy: this service handles confidential tax data. Request bodies and tool arguments are
// never logged, and nothing is written to disk or kept between requests.

// MCP spec (Transport Security): reject requests whose Origin header is not trusted, to block DNS-rebinding
// and cross-site calls from a browser. Requests with no Origin (server-to-server clients) are allowed.
const TRUSTED_HOSTS = ["localhost", "127.0.0.1", "[::1]", "claude.ai", "claude.com", "anthropic.com", "chatgpt.com", "openai.com", "mcpize.com", "mcpize.run"];

export function isTrustedOrigin(origin: string, extra: string[] = []): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
    if (!/^https?:$/.test(new URL(origin).protocol)) return false;
  } catch {
    return false;
  }
  return [...TRUSTED_HOSTS, ...extra].some((t) => host === t || host.endsWith("." + t));
}

export function createApp() {
  const extraOrigins = (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "12mb" }));

  app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin !== undefined && !isTrustedOrigin(String(origin), extraOrigins)) {
      res.status(403).json({ jsonrpc: "2.0", error: { code: -32000, message: "Forbidden: untrusted Origin." }, id: null });
      return;
    }
    next();
  });

  // Health check (required by the MCPize / Cloud Run runtime)
  app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({ status: "healthy" });
  });

  // Stateless Streamable HTTP: a fresh server + transport per request.
  app.post("/mcp", async (req: Request, res: Response) => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
    });
    try {
      const server = createMcpServer();
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  // Streamable HTTP in stateless mode has no server-initiated stream or sessions
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);

  // JSON error handler (Express defaults to HTML). Covers malformed JSON and oversize bodies.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number })?.status;
    if (status === 413) {
      res.status(413).json({ jsonrpc: "2.0", error: { code: -32600, message: "Request too large (limit 12 MB). Split the data by month." }, id: null });
    } else if (status === 400) {
      res.status(400).json({ jsonrpc: "2.0", error: { code: -32700, message: "Invalid JSON body." }, id: null });
    } else {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  });

  return app;
}
