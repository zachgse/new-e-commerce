import "server-only";
import { ValidationError } from "@/lib/errors";
import type { StorageFile } from "./types";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export const ALLOWED_IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
} as const;

type AllowedType = keyof typeof ALLOWED_IMAGE_TYPES;

const startsWith = (b: Uint8Array, sig: number[], offset = 0) =>
  sig.every((v, i) => b[offset + i] === v);

/** Detect the real type from magic bytes. SVG/HTML/etc. return null. */
export function sniffImageType(b: Uint8Array): AllowedType | null {
  if (b.length < 12) return null;
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // RIFF....WEBP
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  // ISO BMFF: ....ftyp avif|avis
  if (startsWith(b, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return null;
}

/**
 * Validate an uploaded image: size <= 2 MB, allowed type verified by magic
 * bytes (the client-supplied MIME type and extension are not trusted), no SVG.
 * Throws ValidationError(fieldErrors.image) on failure.
 */
export async function validateImageUpload(file: File): Promise<StorageFile> {
  const fail = (message: string): never => {
    throw new ValidationError(message, { image: message });
  };
  if (!(file instanceof File) || file.size === 0) fail("Please choose an image file.");
  if (file.size > MAX_IMAGE_BYTES) fail("Image must be 2 MB or smaller.");
  if (file.type === "image/svg+xml" || /\.svgz?$/i.test(file.name)) {
    fail("SVG images are not allowed. Use JPEG, PNG, WebP, or AVIF.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) fail("Image must be 2 MB or smaller.");
  const type = sniffImageType(bytes);
  if (!type) fail("Unsupported image. Use a JPEG, PNG, WebP, or AVIF file.");
  return { bytes, contentType: type as string, originalName: file.name };
}
