import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalDiskStorage } from "@/lib/storage/local-disk";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "pasabuy-store-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

describe("LocalDiskStorage (architecture section 8)", () => {
  it("saves under products/<uuid>.<ext>, ignoring the original name", async () => {
    const s = new LocalDiskStorage(tmp);
    const r = await s.save({ bytes, contentType: "image/jpeg", originalName: "../../evil.php" });
    expect(r.path).toMatch(/^products\/[0-9a-f-]{36}\.jpg$/);
    expect(r.url).toBe(`/media/${r.path}`);
    expect(existsSync(path.join(tmp, r.path))).toBe(true);
  });

  it("rejects unsupported content types", async () => {
    await expect(
      new LocalDiskStorage(tmp).save({ bytes, contentType: "image/svg+xml", originalName: "a.svg" }),
    ).rejects.toThrow(/Unsupported/);
  });

  it("delete removes saved file and is idempotent", async () => {
    const s = new LocalDiskStorage(tmp);
    const r = await s.save({ bytes, contentType: "image/jpeg", originalName: "a.jpg" });
    await s.delete(r.path);
    expect(existsSync(path.join(tmp, r.path))).toBe(false);
    await expect(s.delete(r.path)).resolves.toBeUndefined();
  });

  it("delete refuses traversal and foreign paths", async () => {
    const victim = path.join(tmp, "secret.txt");
    await writeFile(victim, "x");
    await mkdir(path.join(tmp, "products"), { recursive: true });
    const s = new LocalDiskStorage(tmp);
    for (const p of [
      "../../../secret.txt",
      "products/../../../secret.txt",
      "/etc/passwd",
      "products/abc.jpg",
      "products/00000000-0000-0000-0000-000000000000.svg",
    ]) {
      await expect(s.delete(p)).resolves.toBeUndefined();
    }
    expect(existsSync(victim)).toBe(true);
  });
});
