#!/usr/bin/env node
/**
 * media-gen-mcp — stdio transport.
 *
 * Same declarative tool catalog as the HTTP entrypoint (http-server.ts). Meant
 * for local/desktop MCP clients; assets are still written to MEDIA_DIR and
 * URLs are built from PUBLIC_URL (point it at a running http-server instance,
 * or a file:// consumer of MEDIA_DIR).
 */
import dotenv from "dotenv";
dotenv.config();

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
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

const PUBLIC_URL = (process.env.PUBLIC_URL ?? "http://localhost:8000").replace(/\/$/, "");
const LITELLM_BASE_URL = (process.env.LITELLM_BASE_URL ?? "").replace(/\/$/, "");
const LITELLM_API_KEY = process.env.LITELLM_API_KEY ?? "";
const MEDIA_DIR = process.env.MEDIA_DIR ?? "./media";

if (!LITELLM_BASE_URL || !LITELLM_API_KEY) {
  console.error("LITELLM_BASE_URL and LITELLM_API_KEY are required. Aborting.");
  process.exit(1);
}

const litellm = new LiteLLMClient(LITELLM_BASE_URL, LITELLM_API_KEY);
const store = new MediaStore(MEDIA_DIR);
const toolContext: ToolContext = { litellm, store, publicUrl: PUBLIC_URL };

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
  return executeTool(def, args, toolContext);
});

await store.init();
await mcp.connect(new StdioServerTransport());
console.error(`media-gen-mcp (stdio) ready — ${toolDefinitions.length} tools`);
