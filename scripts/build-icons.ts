// Builds the brand icon assets (favicon, apple icon, Open Graph image) from one piece of
// artwork: the lucide ShoppingCart glyph in brand brown.
//
// Run: npx tsx scripts/build-icons.ts
import { writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const BROWN = "#7f534b";
const STROKE = 2.4; // in 24-unit glyph space; 2 is too thin at 16px

// Path data copied from lucide-react (shopping-cart).
const CART = `<g fill="none" stroke="${BROWN}" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round">
<path d="m2.05 2.05 1.099-.028a1 1 0 0 1 1.008.815l2.69 14.347A1 1 0 0 0 7.83 18H18"/>
<path d="M4.563 5h16.435a1 1 0 0 1 .981 1.204l-1.026 6.226A2 2 0 0 1 18.962 14H6.25"/>
<circle cx="18" cy="20" r="2"/>
<circle cx="8" cy="20" r="2"/>
</g>`;

/** The glyph is 24 units wide and optically centred on (12, 12); place it in a box. */
function cartAt(size: number, cx: number, cy: number): string {
  const s = size / 24;
  return `<g transform="translate(${cx - 12 * s} ${cy - 12 * s}) scale(${s})">${CART}</g>`;
}

const svg = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

// White rounded-square tile (stays visible on dark browser tabs), cart filling most of it.
const tile = svg(
  64,
  64,
  `<rect width="64" height="64" rx="14" fill="#fff"/>${cartAt(46, 32, 32)}`,
);
// Apple touch icon: full-bleed square, no corners or transparency (iOS rounds it itself).
const apple = svg(180, 180, `<rect width="180" height="180" fill="#fff"/>${cartAt(124, 90, 90)}`);
const og = svg(1200, 630, `<rect width="1200" height="630" fill="#fff"/>${cartAt(440, 600, 315)}`);

/** Packs PNG entries into an ICO container. */
function packIco(entries: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + 16 * entries.length;
  const dirs = entries.map(({ size, png }) => {
    const d = Buffer.alloc(16);
    d.writeUInt8(size, 0);
    d.writeUInt8(size, 1);
    d.writeUInt16LE(1, 4); // planes
    d.writeUInt16LE(32, 6); // bits per pixel
    d.writeUInt32LE(png.length, 8);
    d.writeUInt32LE(offset, 12);
    offset += png.length;
    return d;
  });
  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.png)]);
}

async function main() {
  const out = (name: string) => path.join(process.cwd(), "app", name);

  writeFileSync(out("icon.svg"), `${tile}\n`);

  // Render the tile at high density, then downscale; ensureAlpha + palette off => 32-bit RGBA.
  const ico = await Promise.all(
    [16, 32, 48].map(async (size) => ({
      size,
      png: await sharp(Buffer.from(tile), { density: 72 * (size / 64) * 4 })
        .resize(size, size)
        .ensureAlpha()
        .png({ palette: false })
        .toBuffer(),
    })),
  );
  writeFileSync(out("favicon.ico"), packIco(ico));

  await sharp(Buffer.from(apple)).flatten({ background: "#fff" }).png().toFile(out("apple-icon.png"));
  await sharp(Buffer.from(og)).flatten({ background: "#fff" }).png().toFile(out("opengraph-image.png"));
  writeFileSync(out("opengraph-image.alt.txt"), "Pasabuy shopping cart icon");
  console.log("Icons written to app/.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
