import { readFile } from "node:fs/promises";
import path from "node:path";
import { SAFE_PATH, defaultUploadsRoot } from "@/lib/storage/local-disk";

// Serves uploaded product images from storage/uploads (outside public/).
// Only products/<uuid>.(jpg|png|webp|avif) is ever readable; anything else is 404.

const TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
};

const notFound = () =>
  new Response("Not found", { status: 404, headers: { "X-Content-Type-Options": "nosniff" } });

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path: segments } = await params;
  const rel = segments.join("/");
  if (!SAFE_PATH.test(rel)) return notFound();

  const root = defaultUploadsRoot();
  const abs = path.join(root, rel);
  if (!abs.startsWith(root + path.sep)) return notFound(); // defense in depth

  let bytes: Buffer;
  try {
    bytes = await readFile(abs);
  } catch {
    return notFound();
  }
  const ext = rel.slice(rel.lastIndexOf(".") + 1);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": TYPES[ext],
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      // File names are random UUIDs and never overwritten, so they are immutable.
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
