#!/usr/bin/env node
/**
 * media-gen-mcp — remote (HTTP) transport.
 *
 * Stateless Streamable-HTTP MCP endpoint at /mcp guarded by a static bearer
 * token (MCP_BEARER): generation costs real money per call, so the endpoint
 * must never be open to the internet. Generated assets are served from
 * /files/* with unguessable names, and /healthz is open for probes.
 *
 * Same declarative tool catalog as the stdio entrypoint (index.ts); only the
 * transport differs.
 */
import dotenv from "dotenv";
dotenv.config();

import { timingSafeEqual } from "crypto";
import http from "http";
import express from "express";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolRequest,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

import { LiteLLMClient } from "./litellm.js";
import { MediaStore } from "./store.js";
import { executeTool, toolDefinitions, toolMap } from "./tools.js";
import type { ToolContext } from "./types.js";

const PORT = Number(process.env.PORT ?? 8000);
const PUBLIC_URL = (process.env.PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const LITELLM_BASE_URL = (process.env.LITELLM_BASE_URL ?? "").replace(/\/$/, "");
const LITELLM_API_KEY = process.env.LITELLM_API_KEY ?? "";
const MCP_BEARER = process.env.MCP_BEARER ?? "";
const MEDIA_DIR = process.env.MEDIA_DIR ?? "/data/media";

if (!LITELLM_BASE_URL || !LITELLM_API_KEY) {
  console.error("LITELLM_BASE_URL and LITELLM_API_KEY are required. Aborting.");
  process.exit(1);
}
if (!MCP_BEARER || MCP_BEARER.length < 24) {
  console.error("MCP_BEARER is required and must be at least 24 characters. Aborting.");
  process.exit(1);
}

const litellm = new LiteLLMClient(LITELLM_BASE_URL, LITELLM_API_KEY);
const store = new MediaStore(MEDIA_DIR);
const toolContext: ToolContext = { litellm, store, publicUrl: PUBLIC_URL };

function bearerMatches(header: string | undefined): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(MCP_BEARER);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

function makeMcpServer(): McpServer {
  const mcp = new McpServer(
    { name: "@aol/media-gen-mcp", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const low = mcp.server;

  low.setRequestHandler(ListToolsRequestSchema, async () => {
    const list: Tool[] = toolDefinitions.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: { type: "object" as const, ...def.inputSchema },
      ...(def.annotations ? { annotations: def.annotations } : {}),
    }));
    return { tools: list };
  });

  low.setRequestHandler(CallToolRequestSchema, async (req: CallToolRequest): Promise<CallToolResult> => {
    const def = toolMap.get(req.params.name);
    if (!def) {
      return { content: [{ type: "text", text: `Unknown tool: ${req.params.name}` }], isError: true };
    }
    const args = (req.params.arguments as Record<string, unknown>) ?? {};
    console.log(`[mcp] tools/call name=${req.params.name}`);
    return executeTool(def, args, toolContext);
  });

  return mcp;
}

async function serveMcp(req: express.Request, res: express.Response): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close().catch(() => {});
  });
  const server = makeMcpServer();
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

const app = express();
app.use(express.json({ limit: "2mb" }));

app.use((req, _res, next) => {
  const bodyMethod = (req.body as { method?: string } | undefined)?.method;
  console.log(`[http] ${req.method} ${req.path}${bodyMethod ? ` rpc=${bodyMethod}` : ""}`);
  next();
});

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, tools: toolDefinitions.length, publicUrl: PUBLIC_URL });
});

// Generated assets. Names embed a random token, so they are unguessable;
// immutable cache because a file never changes once written.
app.use(
  "/files",
  express.static(MEDIA_DIR, {
    index: false,
    dotfiles: "deny",
    immutable: true,
    maxAge: "365d",
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  }),
);

app.all("/mcp", (req, res) => {
  if (!bearerMatches(req.header("authorization"))) {
    res
      .status(401)
      .set("WWW-Authenticate", 'Bearer error="invalid_token"')
      .json({ error: "invalid_token", error_description: "A valid bearer token is required." });
    return;
  }
  serveMcp(req, res).catch((e) => {
    console.error("[mcp] serve error", e);
    if (!res.headersSent) res.status(500).end();
  });
});

const httpServer = http.createServer(app);

store
  .init()
  .then(() => {
    httpServer.listen(PORT, () => {
      console.log(`media-gen-mcp listening on :${PORT}`);
      console.log(`  Public URL:  ${PUBLIC_URL}`);
      console.log(`  MCP:         ${PUBLIC_URL}/mcp (bearer-protected)`);
      console.log(`  Files:       ${PUBLIC_URL}/files/*`);
      console.log(`  LiteLLM:     ${LITELLM_BASE_URL}`);
      console.log(`  Media dir:   ${MEDIA_DIR}`);
      console.log(`  Tools:       ${toolDefinitions.length}`);
    });
  })
  .catch((err) => {
    console.error("failed to initialize media store", err);
    process.exit(1);
  });

function shutdown(signal: string) {
  console.log(`[media-gen-mcp] ${signal} — shutting down…`);
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
