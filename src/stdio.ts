#!/usr/bin/env node
/**
 * Local (desktop) mode: runs over stdio so the tools can read the user's files by path.
 * Nothing leaves the computer. stdout carries the MCP protocol, so all logging goes to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

const server = createMcpServer({ local: true });
await server.connect(new StdioServerTransport());
console.error("gst-reconcile-mcp (local file mode) ready on stdio");
