// D10: uploaded images are served by a route handler from a private root.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ root: "" }));
vi.mock("@/lib/storage/local-disk", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage/local-disk")>()),
  defaultUploadsRoot: () => h.root,
}));

import { GET } from "@/app/media/[...path]/route";

const UUID = "11111111-2222-4333-8444-555555555555";
const call = (segments: string[]) => GET(new Request("http://x/media"), { params: Promise.resolve({ path: segments }) });

beforeAll(async () => {
  h.root = await mkdtemp(path.join(os.tmpdir(), "pasabuy-media-"));
  await mkdir(path.join(h.root, "products"), { recursive: true });
  await writeFile(path.join(h.root, "products", `${UUID}.png`), Buffer.from([1, 2, 3, 4]));
  await writeFile(path.join(h.root, "products", `${UUID}.svg`), "<svg onload=alert(1)/>");
  await writeFile(path.join(h.root, "secret.txt"), "top secret");
});
afterAll(async () => {
  await rm(h.root, { recursive: true, force: true });
});

describe("GET /media/[...path]", () => {
  it("serves a real upload with the right headers", async () => {
    const res = await call(["products", `${UUID}.png`]);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("Content-Length")).toBe("4");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it.each([
    ["traversal (..)", ["products", "..", "secret.txt"]],
    ["traversal in one segment", ["products/../secret.txt"]],
    ["encoded traversal", ["products", "%2e%2e", "secret.txt"]],
    ["encoded traversal slash", ["products%2f..%2fsecret.txt"]],
    ["backslash traversal", ["products", "..\secret.txt"]],
    ["svg is never served", ["products", `${UUID}.svg`]],
    ["non-uuid name", ["products", "logo.png"]],
    ["nul byte", ["products", `${UUID}.png\0.txt`]],
    ["wrong directory", ["other", `${UUID}.png`]],
    ["root file", ["secret.txt"]],
    ["missing file", ["products", "99999999-2222-4333-8444-555555555555.png"]],
    ["empty path", []],
  ])("404 for %s", async (_n, segs) => {
    const res = await call(segs);
    expect(res.status).toBe(404);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await res.text()).not.toContain("top secret");
  });
});
