export type StorageFile = {
  bytes: Uint8Array;
  contentType: string;
  originalName: string;
};

export type StoredFile = {
  /** Public URL to store in the database, e.g. "/media/products/<uuid>.png". */
  url: string;
  /** Adapter-relative path used for delete(), e.g. "products/<uuid>.png". */
  path: string;
};

export interface StorageAdapter {
  save(file: StorageFile): Promise<StoredFile>;
  delete(path: string): Promise<void>;
  /** Adapter path for a URL this adapter produced, or null (seed/external/other-adapter URLs). */
  pathFromUrl(url: string): string | null;
}
