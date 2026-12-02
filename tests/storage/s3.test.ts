import { describe, expect, it, vi } from "vitest";
import { DeleteObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";

import { deriveSupabasePublicUrl, readS3Config } from "@/lib/storage/config";
import { S3Storage } from "@/lib/storage/s3";

const env = {
  S3_ENDPOINT: "https://abcdefgh.storage.supabase.co/storage/v1/s3",
  S3_REGION: "ap-southeast-1",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "products",
};

describe("readS3Config", () => {
  it("returns null when S3_BUCKET is unset", () => {
    expect(readS3Config({})).toBeNull();
  });

  it("derives the Supabase public URL from the S3 endpoint", () => {
    expect(readS3Config(env)?.publicUrl).toBe(
      "https://abcdefgh.supabase.co/storage/v1/object/public/products",
    );
    expect(deriveSupabasePublicUrl("https://abc.supabase.co/storage/v1/s3", "b")).toBe(
      "https://abc.supabase.co/storage/v1/object/public/b",
    );
  });

  it("prefers an explicit S3_PUBLIC_URL and trims its trailing slash", () => {
    expect(readS3Config({ ...env, S3_PUBLIC_URL: "https://cdn.example.com/x/" })?.publicUrl).toBe(
      "https://cdn.example.com/x",
    );
  });

  it("throws when partially configured", () => {
    expect(() => readS3Config({ S3_BUCKET: "products" })).toThrow(/S3_ENDPOINT/);
    expect(() => readS3Config({ ...env, S3_ENDPOINT: "https://s3.example.com" })).toThrow(/S3_PUBLIC_URL/);
  });
});

describe("S3Storage", () => {
  const config = readS3Config(env)!;
  const makeStorage = () => {
    const send = vi.fn().mockResolvedValue({});
    return { send, storage: new S3Storage(config, { send } as unknown as S3Client) };
  };

  it("uploads to products/<uuid>.<ext> and returns the public URL", async () => {
    const { send, storage } = makeStorage();
    const r = await storage.save({ bytes: new Uint8Array([1]), contentType: "image/png", originalName: "../x.svg" });
    expect(r.path).toMatch(/^products\/[0-9a-f-]{36}\.png$/);
    expect(r.url).toBe(`${config.publicUrl}/${r.path}`);
    const cmd = send.mock.calls[0][0];
    expect(cmd).toBeInstanceOf(PutObjectCommand);
    expect(cmd.input).toMatchObject({ Bucket: "products", Key: r.path, ContentType: "image/png" });
    expect(storage.pathFromUrl(r.url)).toBe(r.path);
  });

  it("deletes only safe product keys", async () => {
    const { send, storage } = makeStorage();
    await storage.delete("../secret");
    expect(send).not.toHaveBeenCalled();
    const key = "products/123e4567-e89b-12d3-a456-426614174000.webp";
    await storage.delete(key);
    expect(send.mock.calls[0][0]).toBeInstanceOf(DeleteObjectCommand);
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: "products", Key: key });
  });

  it("ignores URLs it did not produce", () => {
    const { storage } = makeStorage();
    expect(storage.pathFromUrl("/seed/mug.jpg")).toBeNull();
    expect(storage.pathFromUrl("/media/products/123e4567-e89b-12d3-a456-426614174000.png")).toBeNull();
    expect(storage.pathFromUrl(`${config.publicUrl}/products/../x`)).toBeNull();
  });
});
