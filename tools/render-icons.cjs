// Renders every home-screen icon the app offers, plus the default app icons.
// Usage: node tools/render-icons.cjs
//
// Output:
//   icons/icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png
//       the default (plain glass, blue gradient), used by manifest.json and index.html
//   icons/home/<glyph>-<color>-<style>/  one folder per choice:
//       apple-touch-icon.png (180), icon-192.png, icon-512.png, icon-maskable-512.png, manifest.json
// Glyph drawings come from js/icons.js so the app icon always matches the in-app icons.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ICONS = path.join(ROOT, 'icons');

const COLORS = {
  blue: { hi: '#3384e3', lo: '#1c62bb', ink: '#5ea3ee' },
  violet: { hi: '#7b5ef0', lo: '#5a3dcf', ink: '#a593f2' },
  rose: { hi: '#e2477f', lo: '#c22a5f', ink: '#f27aa3' },
};
const STYLES = ['gradient', 'graphite'];
const GRAPHITE = { hi: '#29313d', lo: '#12161c' };
const DEFAULT_ID = 'glass-blue-gradient';

function iconSvg(paths, color, style, glyphScale = 16.5) {
  const c = COLORS[color];
  const bg = style === 'graphite' ? GRAPHITE : c;
  const ink = style === 'graphite' ? c.ink : '#ffffff';
  const offset = (512 - 24 * glyphScale) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${bg.hi}"/>
      <stop offset="1" stop-color="${bg.lo}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <g transform="translate(${offset} ${offset}) scale(${glyphScale})" fill="none" stroke="${ink}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
${paths.map((d) => `    <path d="${d}"/>`).join('\n')}
  </g>
</svg>
`;
}

function manifestFor(id) {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  // This file lives three folders below the app, so app URLs go up three levels.
  // "id" stays the same in every variant and start_url resolves to the same app URL,
  // so every icon choice installs as the same app.
  return {
    ...base,
    start_url: '../../../',
    scope: '../../../',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    theme_color: COLORS[id.split('-')[1]].lo,
  };
}

(async () => {
  const { HOME_GLYPHS, HOME_GLYPH_PATHS } = await import(path.join(ROOT, 'js', 'icons.js'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const render = async (svg, size, file) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    await page.screenshot({ path: file, clip: { x: 0, y: 0, width: size, height: size } });
  };
  const renderSet = async (glyph, color, style, dir, names) => {
    const svg = iconSvg(HOME_GLYPH_PATHS[glyph], color, style);
    const masked = iconSvg(HOME_GLYPH_PATHS[glyph], color, style, 13); // inside Android's safe zone
    await render(svg, 180, path.join(dir, names.apple));
    await render(svg, 192, path.join(dir, names.i192));
    await render(svg, 512, path.join(dir, names.i512));
    await render(masked, 512, path.join(dir, names.mask));
    return svg;
  };

  // Default icons used by manifest.json / index.html
  const names = { apple: 'apple-touch-icon.png', i192: 'icon-192.png', i512: 'icon-512.png', mask: 'icon-maskable-512.png' };
  const defaultSvg = await renderSet('glass', 'blue', 'gradient', ICONS, names);
  fs.writeFileSync(path.join(ICONS, 'icon.svg'), defaultSvg);

  // Every choice offered in the picker
  let count = 0;
  for (const glyph of HOME_GLYPHS) for (const color of Object.keys(COLORS)) for (const style of STYLES) {
    const id = `${glyph}-${color}-${style}`;
    const dir = path.join(ICONS, 'home', id);
    fs.mkdirSync(dir, { recursive: true });
    await renderSet(glyph, color, style, dir, names);
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestFor(id), null, 2) + '\n');
    count++;
  }
  await browser.close();
  console.log(`wrote default icons and ${count} home-screen icon sets (default: ${DEFAULT_ID})`);
})();
