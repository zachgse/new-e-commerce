import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import {
  ALLOWED_IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  sniffImageType,
  validateImageUpload,
} from "@/lib/storage/validate-image";

const pad = (head: number[], len = 32) => {
  const b = new Uint8Array(len);
  b.set(head);
  return b;
};
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

const JPEG = pad([0xff, 0xd8, 0xff, 0xe0]);
const PNG = pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]);
const AVIF = pad([0, 0, 0, 0x1c, ...ascii("ftyp"), ...ascii("avif")]);
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);

const file = (bytes: Uint8Array, name: string, type: string) =>
  new File([bytes as BlobPart], name, { type });

async function failure(f: File) {
  try {
    await validateImageUpload(f);
  } catch (e) {
    return e as ValidationError;
  }
  throw new Error("expected rejection");
}

describe("sniffImageType (architecture section 8)", () => {
  it("detects real formats", () => {
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(WEBP)).toBe("image/webp");
    expect(sniffImageType(AVIF)).toBe("image/avif");
  });
  it("returns null for SVG, short, and RIFF non-WEBP", () => {
    expect(sniffImageType(SVG)).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    expect(sniffImageType(pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")]))).toBeNull();
  });
});

describe("validateImageUpload (PROD image limits, NFR-03)", () => {
  it("max size is 2 MB and 4 types allowed", () => {
    expect(MAX_IMAGE_BYTES).toBe(2 * 1024 * 1024);
    expect(Object.keys(ALLOWED_IMAGE_TYPES).sort()).toEqual([
      "image/avif",
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
  });

  it.each([
    ["a.jpg", "image/jpeg", JPEG],
    ["a.png", "image/png", PNG],
    ["a.webp", "image/webp", WEBP],
    ["a.avif", "image/avif", AVIF],
  ])("accepts %s", async (name, type, bytes) => {
    const r = await validateImageUpload(file(bytes, name, type));
    expect(r.contentType).toBe(type);
    expect(r.originalName).toBe(name);
    expect(r.bytes.length).toBe(bytes.length);
  });

  it("uses sniffed type, not the claimed MIME", async () => {
    const r = await validateImageUpload(file(PNG, "a.jpg", "image/jpeg"));
    expect(r.contentType).toBe("image/png");
  });

  it("rejects SVG by MIME", async () => {
    const e = await failure(file(SVG, "a.bin", "image/svg+xml"));
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.fieldErrors.image).toMatch(/SVG/);
  });
  it("rejects SVG by extension (.svg, .SVGZ)", async () => {
    expect((await failure(file(JPEG, "a.svg", "image/png"))).fieldErrors.image).toMatch(/SVG/);
    expect((await failure(file(JPEG, "a.SVGZ", "image/png"))).fieldErrors.image).toMatch(/SVG/);
  });
  it("rejects SVG body labelled image/png", async () => {
    const e = await failure(file(SVG, "a.png", "image/png"));
    expect(e.fieldErrors.image).toMatch(/Unsupported/);
  });
  it("rejects wrong magic bytes with image/* MIME", async () => {
    const e = await failure(file(pad([1, 2, 3, 4]), "a.jpg", "image/jpeg"));
    expect(e.fieldErrors.image).toMatch(/Unsupported/);
  });
  it("rejects empty file", async () => {
    const e = await failure(file(new Uint8Array(0), "a.png", "image/png"));
    expect(e.fieldErrors.image).toMatch(/choose/);
  });
  it("rejects > 2 MB, accepts exactly 2 MB", async () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set(JPEG);
    expect((await failure(file(big, "a.jpg", "image/jpeg"))).fieldErrors.image).toMatch(/2 MB/);
    const exact = new Uint8Array(MAX_IMAGE_BYTES);
    exact.set(JPEG);
    await expect(validateImageUpload(file(exact, "a.jpg", "image/jpeg"))).resolves.toBeTruthy();
  });
  it("rejects non-File input", async () => {
    const e = await failure({} as File);
    expect(e).toBeInstanceOf(ValidationError);
  });
});
