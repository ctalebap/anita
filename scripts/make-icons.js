// Cuts the extension icons out of design/logo.webp: a square crop with rounded corners.
// Small icons use a tighter crop, so that the face stays readable in the toolbar.
// Rendering is done by Playwright's Chromium: node scripts/make-icons.js [output folder]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ? resolve(process.argv[2]) : join(root, 'src', 'icons');

// Crop squares in source pixels.
const HEAD = { x: 260, y: 75, side: 880 };
const FACE = { x: 330, y: 215, side: 580 };
// pad: transparent margin; the Chrome Web Store wants 96x96 artwork in the 128 icon.
const icons = [
  { size: 16, crop: FACE, pad: 0 },
  { size: 32, crop: FACE, pad: 0 },
  { size: 48, crop: HEAD, pad: 0 },
  { size: 128, crop: HEAD, pad: 16 },
];

// Runs in the page.
async function render({ src, size, crop, pad }) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = (side) => {
    const c = document.createElement('canvas');
    c.width = side; c.height = side;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    return [c, g];
  };
  // Draw large, then halve: one big downscale would alias.
  const art = size - 2 * pad;
  let side = art * 2 ** Math.max(0, Math.ceil(Math.log2(crop.side / art)));
  let [cur, g] = canvas(side);
  g.beginPath();
  g.roundRect(0, 0, side, side, side * 0.22);
  g.clip();
  g.drawImage(img, crop.x, crop.y, crop.side, crop.side, 0, 0, side, side);
  while (side > art) {
    side /= 2;
    const [next, ng] = canvas(side);
    ng.drawImage(cur, 0, 0, side, side);
    cur = next;
  }
  const [final, fg] = canvas(size);
  fg.drawImage(cur, pad, pad);
  return final.toDataURL('image/png').split(',')[1];
}

const src = `data:image/webp;base64,${readFileSync(join(root, 'design', 'logo.webp')).toString('base64')}`;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage();
  for (const icon of icons) {
    writeFileSync(join(out, `${icon.size}.png`), Buffer.from(await page.evaluate(render, { src, ...icon }), 'base64'));
  }
} finally {
  await browser.close();
}
console.log('icons written to', out);
