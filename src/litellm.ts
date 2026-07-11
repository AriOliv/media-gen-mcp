/**
 * Minimal LiteLLM client for the two OpenAI-compatible surfaces this MCP uses:
 *
 *   POST /v1/images/generations          → { data: [{ b64_json, ... }] }
 *   POST /v1/videos          (multipart) → { id, status, ... }   (async job)
 *   GET  /v1/videos/{id}                 → { id, status, error?, ... }
 *   GET  /v1/videos/{id}/content         → raw MP4 bytes
 *
 * Works against LiteLLM or any OpenAI-compatible gateway exposing the same
 * routes (the video API mirrors OpenAI's Sora endpoints; LiteLLM maps Veo
 * onto it).
 */

export interface ImageGenerationResult {
  b64Images: string[];
  revisedPrompt?: string;
}

export interface VideoJob {
  id: string;
  status: string;
  model?: string;
  error?: unknown;
}

export class LiteLLMError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "LiteLLMError";
  }
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } };
    return parsed.error?.message ?? text.slice(0, 500);
  } catch {
    return text.slice(0, 500);
  }
}

export class LiteLLMClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
  }

  private authHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}` };
  }

  async generateImage(params: {
    model: string;
    prompt: string;
    n?: number;
  }): Promise<ImageGenerationResult> {
    const res = await fetch(`${this.baseUrl}/v1/images/generations`, {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({
        model: params.model,
        prompt: params.prompt,
        n: params.n ?? 1,
      }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      throw new LiteLLMError(`image generation failed: ${await readError(res)}`, res.status);
    }
    const body = (await res.json()) as {
      data?: Array<{ b64_json?: string; revised_prompt?: string }>;
    };
    const b64Images = (body.data ?? [])
      .map((d) => d.b64_json)
      .filter((b): b is string => typeof b === "string" && b.length > 0);
    if (b64Images.length === 0) {
      throw new LiteLLMError("image generation returned no image data");
    }
    return { b64Images, revisedPrompt: body.data?.[0]?.revised_prompt };
  }

  async createVideo(params: {
    model: string;
    prompt: string;
    seconds?: string;
    size?: string;
    inputReference?: { bytes: Uint8Array; contentType: string };
  }): Promise<VideoJob> {
    const form = new FormData();
    form.set("model", params.model);
    form.set("prompt", params.prompt);
    if (params.seconds) form.set("seconds", params.seconds);
    if (params.size) form.set("size", params.size);
    if (params.inputReference) {
      form.set(
        "input_reference",
        new Blob([params.inputReference.bytes as BlobPart], { type: params.inputReference.contentType }),
        "reference",
      );
    }
    const res = await fetch(`${this.baseUrl}/v1/videos`, {
      method: "POST",
      headers: this.authHeaders(),
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new LiteLLMError(`video creation failed: ${await readError(res)}`, res.status);
    }
    return (await res.json()) as VideoJob;
  }

  async getVideo(videoId: string): Promise<VideoJob> {
    const res = await fetch(`${this.baseUrl}/v1/videos/${encodeURIComponent(videoId)}`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      throw new LiteLLMError(`video status failed: ${await readError(res)}`, res.status);
    }
    return (await res.json()) as VideoJob;
  }

  async downloadVideoContent(videoId: string): Promise<Uint8Array> {
    const res = await fetch(`${this.baseUrl}/v1/videos/${encodeURIComponent(videoId)}/content`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) {
      throw new LiteLLMError(`video download failed: ${await readError(res)}`, res.status);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}
