import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { createMcpServer } from "./server.js";

// Privacy: this service handles confidential tax data. Request bodies and tool arguments are
// never logged, and nothing is written to disk or kept between requests.

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "12mb" }));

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
