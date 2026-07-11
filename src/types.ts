/**
 * Shared types for the media-gen MCP.
 */
import type { LiteLLMClient } from "./litellm.js";
import type { MediaStore } from "./store.js";

/** JSON-Schema-ish shape used by MCP tool input schemas. */
export interface ToolInputSchema {
  properties: Record<string, object>;
  required?: string[];
}

/** Everything a tool handler needs, injected by the entrypoint. */
export interface ToolContext {
  litellm: LiteLLMClient;
  store: MediaStore;
  /** Public base URL used to build asset links (no trailing slash). */
  publicUrl: string;
}

export interface ToolResultContent {
  [key: string]: unknown;
  type: "text";
  text: string;
}

export interface ToolResult {
  [key: string]: unknown;
  content: ToolResultContent[];
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

/** One line of the media index (index.jsonl). */
export interface MediaIndexEntry {
  id: string;
  kind: "image" | "video";
  model: string;
  prompt: string;
  file: string;
  created_at: string;
  /** Upstream id (LiteLLM video id) — used to dedupe downloads. */
  source_id?: string;
}
