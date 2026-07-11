/**
 * Flat-file media store: generated assets live in MEDIA_DIR and an append-only
 * index.jsonl records what each file is. File names embed a random token so
 * public URLs are unguessable without being authenticated.
 */
import { randomBytes } from "crypto";
import { appendFile, mkdir, readFile, writeFile } from "fs/promises";
import path from "path";

import type { MediaIndexEntry } from "./types.js";

function newId(prefix: string): string {
  const time = Date.now().toString(36);
  const rand = randomBytes(9).toString("base64url");
  return `${prefix}_${time}${rand}`;
}

export class MediaStore {
  private readonly indexPath: string;

  constructor(private readonly dir: string) {
    this.indexPath = path.join(dir, "index.jsonl");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  get directory(): string {
    return this.dir;
  }

  async saveImage(bytes: Uint8Array, meta: { model: string; prompt: string }): Promise<MediaIndexEntry> {
    const id = newId("img");
    const file = `${id}.png`;
    await writeFile(path.join(this.dir, file), bytes);
    return this.record({
      id,
      kind: "image",
      model: meta.model,
      prompt: meta.prompt,
      file,
      created_at: new Date().toISOString(),
    });
  }

  async saveVideo(
    bytes: Uint8Array,
    meta: { model: string; prompt: string; sourceId: string },
  ): Promise<MediaIndexEntry> {
    const id = newId("vid");
    const file = `${id}.mp4`;
    await writeFile(path.join(this.dir, file), bytes);
    return this.record({
      id,
      kind: "video",
      model: meta.model,
      prompt: meta.prompt,
      file,
      created_at: new Date().toISOString(),
      source_id: meta.sourceId,
    });
  }

  private async record(entry: MediaIndexEntry): Promise<MediaIndexEntry> {
    await appendFile(this.indexPath, `${JSON.stringify(entry)}\n`);
    return entry;
  }

  async list(limit: number): Promise<MediaIndexEntry[]> {
    const entries = await this.readAll();
    return entries.slice(-limit).reverse();
  }

  /** A video job already downloaded? (dedupe repeat get_video calls) */
  async findBySourceId(sourceId: string): Promise<MediaIndexEntry | undefined> {
    const entries = await this.readAll();
    return entries.find((e) => e.source_id === sourceId);
  }

  private async readAll(): Promise<MediaIndexEntry[]> {
    let raw: string;
    try {
      raw = await readFile(this.indexPath, "utf8");
    } catch {
      return [];
    }
    const out: MediaIndexEntry[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as MediaIndexEntry);
      } catch {
        // Skip corrupt lines rather than failing the whole listing.
      }
    }
    return out;
  }
}
