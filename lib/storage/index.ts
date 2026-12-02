import "server-only";
import { readS3Config } from "./config";
import { LocalDiskStorage } from "./local-disk";
import { S3Storage } from "./s3";
import type { StorageAdapter } from "./types";

export type { StorageAdapter, StorageFile, StoredFile } from "./types";
export { validateImageUpload, MAX_IMAGE_BYTES, ALLOWED_IMAGE_TYPES } from "./validate-image";

let instance: StorageAdapter | undefined;

/**
 * Storage factory: S3-compatible bucket (e.g. Supabase) when S3_BUCKET is set,
 * otherwise local disk. Vercel's filesystem is read-only, so S3 is required there.
 */
export function getStorage(): StorageAdapter {
  if (instance) return instance;
  const s3 = readS3Config();
  if (s3) return (instance = new S3Storage(s3));
  if (process.env.VERCEL) {
    throw new Error("Image uploads on Vercel need S3 storage: set S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.");
  }
  return (instance = new LocalDiskStorage());
}
