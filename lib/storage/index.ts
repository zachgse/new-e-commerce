import "server-only";
import { LocalDiskStorage } from "./local-disk";
import type { StorageAdapter } from "./types";

export type { StorageAdapter, StorageFile, StoredFile } from "./types";
export { validateImageUpload, MAX_IMAGE_BYTES, ALLOWED_IMAGE_TYPES } from "./validate-image";

let instance: StorageAdapter | undefined;

/** Storage factory. Swap the implementation here for S3/R2/Firebase later. */
export function getStorage(): StorageAdapter {
  return (instance ??= new LocalDiskStorage());
}
