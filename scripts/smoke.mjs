#!/usr/bin/env node
/**
 * Smoke test against a running http-server instance:
 *   initialize → tools/list → (optionally) generate_image
 *
 * Usage:
 *   MCP_URL=http://localhost:8000/mcp MCP_BEARER=... node scripts/smoke.mjs
 *   SMOKE_GENERATE=1 ... node scripts/smoke.mjs   # also runs a real (paid) image generation
 */
const MCP_URL = process.env.MCP_URL ?? "http://localhost:8000/mcp";
const MCP_BEARER = process.env.MCP_BEARER ?? "";

async function rpc(body) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(MCP_BEARER ? { authorization: `Bearer ${MCP_BEARER}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const dataLines = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  return JSON.parse(dataLines.length ? dataLines[dataLines.length - 1] : text);
}

const init = await rpc({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } },
});
console.log("server:", init.result?.serverInfo?.name, init.result?.serverInfo?.version);

const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
const tools = list.result?.tools ?? [];
console.log(`tools (${tools.length}):`, tools.map((t) => t.name).join(", "));
if (tools.length === 0) {
  console.error("FAIL: no tools listed");
  process.exit(1);
}

if (process.env.SMOKE_GENERATE === "1") {
  console.log("generating a test image (this costs money)…");
  const call = await rpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "generate_image",
      arguments: { prompt: "a tiny robot holding a paintbrush, flat minimal illustration", model: "nano-banana-2" },
    },
  });
  console.log("result:", call.result?.content?.[0]?.text?.slice(0, 400));
  if (call.result?.isError) process.exit(1);
}

console.log("OK");
