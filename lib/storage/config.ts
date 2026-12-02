// Not server-only: next.config.ts imports this to allow the bucket in next/image.

export type S3Config = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Public base URL for objects, without trailing slash. */
  publicUrl: string;
};

const trim = (v: string | undefined) => v?.trim() || undefined;

/**
 * Supabase's S3 endpoint is https://<ref>.storage.supabase.co/storage/v1/s3 and
 * public objects live at https://<ref>.supabase.co/storage/v1/object/public/<bucket>/<key>.
 */
export function deriveSupabasePublicUrl(endpoint: string, bucket: string): string | undefined {
  const m = /^https:\/\/([a-z0-9]+)\.(?:storage\.)?supabase\.co\/storage\/v1\/s3\/?$/i.exec(endpoint);
  return m ? `https://${m[1]}.supabase.co/storage/v1/object/public/${bucket}` : undefined;
}

/**
 * S3 storage config from env, or null when S3_BUCKET is unset (local disk is used).
 * Throws when S3 is partially configured so a deploy fails loudly, not silently.
 */
export function readS3Config(env: Record<string, string | undefined> = process.env): S3Config | null {
  const bucket = trim(env.S3_BUCKET);
  if (!bucket) return null;

  const endpoint = trim(env.S3_ENDPOINT);
  const accessKeyId = trim(env.S3_ACCESS_KEY_ID);
  const secretAccessKey = trim(env.S3_SECRET_ACCESS_KEY);
  const missing = Object.entries({ S3_ENDPOINT: endpoint, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) throw new Error(`S3_BUCKET is set but ${missing.join(", ")} missing.`);

  const publicUrl = (trim(env.S3_PUBLIC_URL) ?? deriveSupabasePublicUrl(endpoint!, bucket))?.replace(/\/+$/, "");
  if (!publicUrl) throw new Error("S3_PUBLIC_URL is required for non-Supabase S3 endpoints.");

  return {
    endpoint: endpoint!,
    region: trim(env.S3_REGION) ?? "us-east-1",
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
    bucket,
    publicUrl,
  };
}
