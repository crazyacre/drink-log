// Renders icons/icon.svg to the PNG sizes the manifest and iOS need.
// Usage: node tools/render-icons.cjs
// The maskable icon keeps the full-bleed background and shrinks only the glyph,
// so it stays inside Android's circular safe zone.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'icons');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');

function withGlyphScale(source, scale) {
  const offset = (512 - 24 * scale) / 2;
  return source.replace(/(<g id="glyph" transform=")[^"]*(")/, `$1translate(${offset} ${offset}) scale(${scale})$2`);
}

const jobs = [
  { file: 'icon-192.png', size: 192, svg },
  { file: 'icon-512.png', size: 512, svg },
  { file: 'apple-touch-icon.png', size: 180, svg },
  { file: 'icon-maskable-512.png', size: 512, svg: withGlyphScale(svg, 13) },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const job of jobs) {
    const { file, size } = job;
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0">${job.svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    await page.screenshot({ path: path.join(dir, file), clip: { x: 0, y: 0, width: size, height: size } });
    console.log('wrote', file);
  }
  await browser.close();
})();
