import "server-only";
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { S3Config } from "./config";
import { SAFE_PATH } from "./local-disk";
import { ALLOWED_IMAGE_TYPES } from "./validate-image";
import type { StorageAdapter, StorageFile, StoredFile } from "./types";

/**
 * S3-compatible storage (Supabase Storage, R2, AWS). Objects are stored at
 * products/<uuid>.<ext> in a public bucket; the DB stores the public URL.
 */
export class S3Storage implements StorageAdapter {
  private readonly client: S3Client;

  constructor(
    private readonly config: S3Config,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: true, // required by Supabase; harmless elsewhere
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      });
  }

  async save(file: StorageFile): Promise<StoredFile> {
    const ext = ALLOWED_IMAGE_TYPES[file.contentType as keyof typeof ALLOWED_IMAGE_TYPES];
    if (!ext) throw new Error(`Unsupported content type: ${file.contentType}`);
    const key = `products/${randomUUID()}.${ext}`; // name never derived from user input
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: file.bytes,
        ContentType: file.contentType,
        // UUID names are never overwritten, so objects are immutable.
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
    return { url: `${this.config.publicUrl}/${key}`, path: key };
  }

  async delete(key: string): Promise<void> {
    if (!SAFE_PATH.test(key)) return; // only ever delete our own product uploads
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  pathFromUrl(url: string): string | null {
    const prefix = `${this.config.publicUrl}/`;
    if (!url.startsWith(prefix)) return null;
    const key = url.slice(prefix.length);
    return SAFE_PATH.test(key) ? key : null;
  }
}
