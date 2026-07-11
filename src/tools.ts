/**
 * Declarative tool catalog.
 *
 * Design follows the hosted media-MCP pattern (à la Higgsfield): generation is
 * asynchronous where the upstream is asynchronous (video), results are returned
 * as public URLs instead of inline base64, and every tool spells out model
 * choices and cost so an agent can pick deliberately.
 *
 * Model routing is delegated to a LiteLLM / OpenAI-compatible gateway:
 *   images → POST /v1/images/generations  (Nano Banana = Gemini image models)
 *   videos → POST /v1/videos + polling    (Veo 3.1 family)
 */
import type { McpToolDefinition, MediaIndexEntry, ToolContext, ToolResult } from "./types.js";
import { LiteLLMError } from "./litellm.js";

export const IMAGE_MODELS = ["nano-banana-pro", "nano-banana-2"] as const;
export const VIDEO_MODELS = ["veo-3.1", "veo-3.1-lite"] as const;
const DEFAULT_IMAGE_MODEL: (typeof IMAGE_MODELS)[number] = "nano-banana-pro";
const DEFAULT_VIDEO_MODEL: (typeof VIDEO_MODELS)[number] = "veo-3.1";

const MAX_REFERENCE_BYTES = 15 * 1024 * 1024;

function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function assetUrl(ctx: ToolContext, entry: MediaIndexEntry): string {
  return `${ctx.publicUrl}/files/${entry.file}`;
}

function str(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

async function fetchReferenceImage(url: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (!res.ok) throw new Error(`reference image fetch failed with HTTP ${res.status}`);
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) {
    throw new Error(`reference URL is not an image (content-type: ${contentType || "unknown"})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_REFERENCE_BYTES) {
    throw new Error(`reference image exceeds ${MAX_REFERENCE_BYTES / (1024 * 1024)}MB limit`);
  }
  return { bytes, contentType };
}

export const toolDefinitions: McpToolDefinition[] = [
  {
    name: "generate_image",
    description:
      "Generate one or more images from a text prompt using Google's Nano Banana models " +
      "(Gemini image generation). Returns public URLs to the generated PNGs — pass those " +
      "URLs onward instead of re-downloading the bytes. Synchronous: the call returns when " +
      "the images are ready (typically a few seconds). " +
      "Models: 'nano-banana-pro' (Gemini 3 Pro Image — highest quality, default) and " +
      "'nano-banana-2' (Gemini 3.1 Flash Image — faster and cheaper, good for drafts and iterations).",
    inputSchema: {
      properties: {
        prompt: {
          type: "string",
          description:
            "What to generate. Be specific about subject, style, composition, and lighting for best results.",
        },
        model: {
          type: "string",
          enum: [...IMAGE_MODELS],
          description: "Image model. Default nano-banana-pro.",
        },
        n: {
          type: "number",
          description: "Number of images to generate (1-4). Default 1.",
        },
      },
      required: ["prompt"],
    },
    annotations: { destructiveHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const prompt = str(args, "prompt");
      if (!prompt) return fail("prompt is required");
      const model = str(args, "model") ?? DEFAULT_IMAGE_MODEL;
      if (!(IMAGE_MODELS as readonly string[]).includes(model)) {
        return fail(`unknown model '${model}' — use one of: ${IMAGE_MODELS.join(", ")}`);
      }
      const nRaw = typeof args.n === "number" ? Math.floor(args.n) : 1;
      const n = Math.min(Math.max(nRaw, 1), 4);

      const result = await ctx.litellm.generateImage({ model, prompt, n });
      const images = [];
      for (const b64 of result.b64Images) {
        const entry = await ctx.store.saveImage(Buffer.from(b64, "base64"), { model, prompt });
        images.push({ id: entry.id, url: assetUrl(ctx, entry) });
      }
      return ok({
        model,
        ...(result.revisedPrompt ? { revised_prompt: result.revisedPrompt } : {}),
        images,
      });
    },
  },

  {
    name: "generate_video",
    description:
      "Start an ASYNCHRONOUS video generation job with Google's Veo models. Returns a " +
      "video_id immediately — poll it with the get_video tool every ~10s until status is " +
      "'completed', which yields the final MP4 URL. Optionally pass image_url to animate a " +
      "still image (image-to-video). " +
      "Models and cost: 'veo-3.1' (flagship quality with native audio, ~$0.40 per second of " +
      "video, default) and 'veo-3.1-lite' (~$0.05 per second — use for drafts and iterations).",
    inputSchema: {
      properties: {
        prompt: {
          type: "string",
          description:
            "What to generate. Describe subject, motion, camera work (pan/zoom/tracking), and mood.",
        },
        model: {
          type: "string",
          enum: [...VIDEO_MODELS],
          description: "Video model. Default veo-3.1 (use veo-3.1-lite for cheap drafts).",
        },
        seconds: {
          type: "string",
          enum: ["4", "6", "8"],
          description: "Clip duration in seconds. Default 4.",
        },
        size: {
          type: "string",
          enum: ["1280x720", "720x1280"],
          description: "Resolution / orientation: 1280x720 landscape, 720x1280 portrait. Optional.",
        },
        image_url: {
          type: "string",
          description:
            "Optional reference image URL (e.g. from generate_image) to animate — image-to-video.",
        },
      },
      required: ["prompt"],
    },
    annotations: { destructiveHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const prompt = str(args, "prompt");
      if (!prompt) return fail("prompt is required");
      const model = str(args, "model") ?? DEFAULT_VIDEO_MODEL;
      if (!(VIDEO_MODELS as readonly string[]).includes(model)) {
        return fail(`unknown model '${model}' — use one of: ${VIDEO_MODELS.join(", ")}`);
      }
      const seconds = str(args, "seconds") ?? "4";
      const size = str(args, "size");
      const imageUrl = str(args, "image_url");

      let inputReference;
      if (imageUrl) {
        try {
          inputReference = await fetchReferenceImage(imageUrl);
        } catch (err) {
          return fail(`could not fetch image_url: ${(err as Error).message}`);
        }
      }

      const job = await ctx.litellm.createVideo({ model, prompt, seconds, size, inputReference });
      return ok({
        video_id: job.id,
        status: job.status,
        model,
        seconds,
        next_step: "Poll with the get_video tool (every ~10s) until status is 'completed'.",
      });
    },
  },

  {
    name: "get_video",
    description:
      "Check a video generation job started by generate_video. While the job is running it " +
      "returns the current status; once completed it downloads the MP4, stores it, and " +
      "returns its public URL. Safe to call repeatedly — completed videos are cached.",
    inputSchema: {
      properties: {
        video_id: {
          type: "string",
          description: "The video_id returned by generate_video.",
        },
      },
      required: ["video_id"],
    },
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const videoId = str(args, "video_id");
      if (!videoId) return fail("video_id is required");

      // Already downloaded? Serve the cached asset without touching upstream.
      const existing = await ctx.store.findBySourceId(videoId);
      if (existing) {
        return ok({ status: "completed", url: assetUrl(ctx, existing), model: existing.model });
      }

      const job = await ctx.litellm.getVideo(videoId);
      if (job.status === "completed") {
        const bytes = await ctx.litellm.downloadVideoContent(videoId);
        const entry = await ctx.store.saveVideo(bytes, {
          model: job.model ?? "veo",
          prompt: "",
          sourceId: videoId,
        });
        return ok({ status: "completed", url: assetUrl(ctx, entry), model: entry.model });
      }
      if (job.status === "failed") {
        return fail(`video generation failed: ${JSON.stringify(job.error ?? "unknown error")}`);
      }
      return ok({
        status: job.status,
        hint: "Still generating — poll again in ~10s.",
      });
    },
  },

  {
    name: "list_generations",
    description:
      "Browse recently generated media (images and videos) with their public URLs, models, " +
      "and prompts — newest first.",
    inputSchema: {
      properties: {
        limit: {
          type: "number",
          description: "Max entries to return (1-100). Default 20.",
        },
      },
    },
    annotations: { destructiveHint: false, idempotentHint: true },
    handler: async (args, ctx) => {
      const limitRaw = typeof args.limit === "number" ? Math.floor(args.limit) : 20;
      const limit = Math.min(Math.max(limitRaw, 1), 100);
      const entries = await ctx.store.list(limit);
      return ok({
        generations: entries.map((e) => ({
          id: e.id,
          kind: e.kind,
          model: e.model,
          prompt: e.prompt,
          created_at: e.created_at,
          url: assetUrl(ctx, e),
        })),
      });
    },
  },
];

export const toolMap = new Map(toolDefinitions.map((d) => [d.name, d]));

/** Uniform error wrapping so upstream failures surface as tool errors, not crashes. */
export async function executeTool(
  def: McpToolDefinition,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  try {
    return await def.handler(args, ctx);
  } catch (err) {
    if (err instanceof LiteLLMError) {
      return fail(`${def.name}: ${err.message}`);
    }
    return fail(`${def.name}: unexpected error — ${(err as Error).message}`);
  }
}
