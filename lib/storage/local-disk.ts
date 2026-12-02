import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { ALLOWED_IMAGE_TYPES } from "./validate-image";
import type { StorageAdapter, StorageFile, StoredFile } from "./types";

/** URL prefix served by `app/media/[...path]/route.ts`. */
export const MEDIA_URL_PREFIX = "/media";
/** The only adapter-relative paths that exist: products/<uuid>.<ext>. */
export const SAFE_PATH = /^products\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|avif)$/;

/** Uploads live outside `public/` (files added there after build are not reliably served). */
export function defaultUploadsRoot(): string {
  return path.join(process.cwd(), "storage", "uploads");
}

/** Dev/default storage: storage/uploads/products/<uuid>.<ext> (D10), served via /media. */
export class LocalDiskStorage implements StorageAdapter {
  private readonly root: string;

  constructor(root?: string) {
    this.root = root ?? defaultUploadsRoot();
  }

  async save(file: StorageFile): Promise<StoredFile> {
    const ext = ALLOWED_IMAGE_TYPES[file.contentType as keyof typeof ALLOWED_IMAGE_TYPES];
    if (!ext) throw new Error(`Unsupported content type: ${file.contentType}`);
    const rel = `products/${randomUUID()}.${ext}`; // name never derived from user input
    const abs = path.join(this.root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, file.bytes);
    return { url: `${MEDIA_URL_PREFIX}/${rel}`, path: rel };
  }

  pathFromUrl(url: string): string | null {
    const prefix = `${MEDIA_URL_PREFIX}/`;
    if (!url.startsWith(prefix)) return null;
    const rel = url.slice(prefix.length);
    return SAFE_PATH.test(rel) ? rel : null;
  }

  async delete(rel: string): Promise<void> {
    if (!SAFE_PATH.test(rel)) return; // refuse traversal / foreign paths
    try {
      await unlink(path.join(this.root, rel));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}
