// End-to-end smoke test of the acceptance checks, in headless Chromium with iPhone emulation.
// Usage: node tests/e2e.smoke.cjs [screenshot-dir]
// Needs the `playwright` package and a Chromium it can launch.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.argv[2];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function serve() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

let failures = 0;
function check(cond, msg) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
}

(async () => {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], timezoneId: 'America/New_York', serviceWorkers: 'allow', acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
  const noHScroll = async (label) => check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll: ${label}`);

  await page.goto(url);
  await page.waitForSelector('#view-onboarding:not([hidden])');
  check(await page.isVisible('#view-onboarding'), 'first run shows onboarding');
  check((await page.textContent('#view-onboarding .safety')).includes('Do not use it to decide'), 'onboarding shows safety wording');
  check(await page.isVisible('#ob-install .home-icon-picker'), 'Safari install note offers the home-screen icon picker');
  check((await page.textContent('#ob-install .home-icon-note')).includes('deletes your log unless you Export'), 'icon picker warns that changing the icon later loses data without a backup');
  await noHScroll('onboarding');
  await shot('01-onboarding');

  // Profile: 40 y, male, 176 lb, 5 ft 11 in
  await page.fill('[aria-label="Age in years"]', '40');
  await page.click('.segmented[aria-label="Sex"] >> text=Male');
  await page.fill('[aria-label="Weight in pounds"]', '176');
  await page.fill('[aria-label="Height, feet"]', '5');
  await page.fill('[aria-label="Height, inches"]', '11');
  await page.locator('[aria-label="Height, inches"]').dispatchEvent('change');
  await page.click('text=Start logging');
  await page.waitForSelector('#view-log:not([hidden])');
  check(true, 'profile saved, lands on log screen');
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('drinklog.profile')).height_cm > 179), 'profile stored in localStorage (cm)');

  // Three taps: (open app) + type + amount
  await page.tap('button[data-type="beer"]');
  await page.waitForSelector('#sheet[open]');
  await noHScroll('amount sheet');
  await shot('02-amount-sheet');
  await page.tap('#sheet .preset-btn >> nth=0');
  await page.waitForSelector('#toast:not([hidden])');
  check(!(await page.isVisible('#sheet')), 'preset tap saves and closes the sheet');
  check((await page.textContent('#today-std')) === '1.0', '12 oz beer = 1.0 standard drink today');
  check(await page.isVisible('#toast-undo'), 'confirmation shows Undo');
  await shot('03-logged');

  await page.tap('#toast-undo');
  await page.waitForTimeout(200);
  check((await page.textContent('#today-std')) === '0.0', 'Undo removes the last log');
  check((await page.evaluate(() => new Promise((r) => { const q = indexedDB.open('drink-log'); q.onsuccess = () => { const g = q.result.transaction('drinks').objectStore('drinks').count(); g.onsuccess = () => r(g.result); }; }))) === 0, 'Undo also removes it from IndexedDB');

  // "Had this earlier", custom ABV
  await page.tap('button[data-type="wine"]');
  await page.tap('#sheet >> text=1 hr ago');
  await page.tap('#sheet >> text=5 oz');
  await page.tap('button[data-type="beer"]');
  await page.fill('#sheet-abv', '7');
  await page.tap('#sheet >> text=16 oz');
  await page.tap('button[data-type="other"]');
  await page.fill('#sheet-abv', '4.5');
  await page.fill('#sheet-vol', '12');
  await page.fill('#sheet-note', 'Hard seltzer');
  await page.tap('#sheet >> text=Log it');
  await page.waitForTimeout(200);
  const rows = await page.$$eval('#today-list .entry-title', (els) => els.map((e) => e.textContent));
  check(rows.length === 3, `three drinks listed today (${rows.join(' | ')})`);
  const bac = parseFloat(await page.textContent('#now-bac'));
  check(bac > 0.005 && bac < 0.08, `current BAC estimate shown (${bac})`);
  await shot('04-log-with-drinks');

  // Persistence across close/reopen
  await page.reload();
  await page.waitForSelector('#view-log:not([hidden])');
  check((await page.$$('#today-list li')).length === 3, 'data survives reload');

  // Curve
  await page.tap('#tabbar >> text=Curve');
  await page.waitForSelector('#chart svg');
  check((await page.$$('#chart .now-line')).length === 1 && (await page.textContent('#chart svg')).includes('Now'), 'curve has a now marker');
  check((await page.textContent('#chart svg')).includes('0.08'), 'curve has a 0.08 reference line');
  check((await page.textContent('#curve-stats')).includes('Back to 0.00'), 'curve shows projected time back to 0.00');
  check((await page.textContent('#view-curve .safety')).includes('rough estimate'), 'curve screen shows safety wording');
  await page.waitForTimeout(400); // let the screen's fade-in finish before aiming at the chart
  const box = await page.locator('#chart svg').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.waitForTimeout(100);
  check(await page.isVisible('.tooltip'), 'pointer on curve shows tooltip');
  await noHScroll('curve');
  await shot('05-curve');

  // Calendar
  await page.tap('#tabbar >> text=Calendar');
  await page.waitForSelector('#cal-grid .cal-day');
  check((await page.$$('#cal-grid .cal-day.today[class*="lvl"]')).length === 1, 'today is shaded as a drinking day');
  await noHScroll('calendar');
  await shot('06-calendar');
  await page.tap('#cal-grid .cal-day.today');
  await page.waitForSelector('#day-dialog[open]');
  check((await page.$$('#day-list li')).length === 3, 'day view lists entries');
  await page.tap('#day-list li >> nth=0');
  await page.waitForSelector('#edit-dialog[open]');
  await page.fill('#edit-abv', '13.5');
  await page.tap('#edit-form >> text=Save');
  await page.waitForTimeout(200);
  check((await page.textContent('#day-list')).includes('13.5%'), 'editing an entry updates it');
  await shot('07-day');
  await page.tap('#day-dialog [data-close]');

  // Settings, export, delete, import
  await page.tap('#tabbar >> text=Settings');
  await page.waitForSelector('#settings-root .settings-section');
  check((await page.textContent('#settings-root')).includes('44.'), 'settings shows body water ≈ 44.x L');
  await noHScroll('settings');
  await shot('08-settings');
  // Appearance: color + font apply at once and persist
  await page.tap('.choice-grid[aria-label="Color"] >> text=Violet');
  await page.tap('.choice-grid[aria-label="Font"] >> text=Rounded');
  const themed = await page.evaluate(() => [document.documentElement.dataset.accent, document.documentElement.dataset.font, getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()]);
  check(themed[0] === 'violet' && themed[1] === 'rounded' && themed[2] === '#6a4ce2', `appearance applies immediately (${themed.join(', ')})`);
  await page.reload();
  await page.waitForSelector('#view-log:not([hidden])');
  check(await page.evaluate(() => document.documentElement.dataset.accent === 'violet' && document.documentElement.dataset.font === 'rounded'), 'appearance survives reload');
  await page.tap('#tabbar >> text=Settings');
  await page.waitForSelector('#settings-root .settings-section');

  // Home-screen icon: default is the plain glass; picking swaps the icon links before install
  const links = () => page.evaluate(() => [document.getElementById('apple-icon').getAttribute('href'), document.getElementById('manifest-link').getAttribute('href')]);
  check((await links())[0] === 'icons/apple-touch-icon.png', 'default home icon uses the root icon files');
  await page.tap('#settings-root [data-home-glyph="beer"]');
  await page.tap('#settings-root [data-home-color="rose"]');
  await page.tap('#settings-root [data-home-style="graphite"]');
  const chosen = await links();
  check(chosen[0] === 'icons/home/beer-rose-graphite/apple-touch-icon.png' && chosen[1] === 'icons/home/beer-rose-graphite/manifest.json', `home icon picker swaps icon + manifest (${chosen.join(', ')})`);
  await page.waitForFunction(() => { const i = document.querySelector('.home-icon-preview img'); return i && i.complete && i.naturalWidth === 180; });
  check(true, 'home icon preview loads the chosen 180px icon');
  const variant = await page.evaluate(async () => { const m = await (await fetch('icons/home/beer-rose-graphite/manifest.json')).json(); const u = new URL(m.start_url, location.origin + '/icons/home/beer-rose-graphite/manifest.json'); const ok = await Promise.all(m.icons.map(async (i) => (await fetch(new URL(i.src, location.origin + '/icons/home/beer-rose-graphite/'))).ok)); return { id: m.id, start: u.pathname, ok: ok.every(Boolean) }; });
  check(variant.id === './' && variant.start === '/' && variant.ok, `variant manifest keeps app id/start and its icons exist (${JSON.stringify(variant)})`);
  await page.reload();
  await page.waitForSelector('#view-log:not([hidden])');
  check((await links())[0] === 'icons/home/beer-rose-graphite/apple-touch-icon.png', 'home icon choice applies before first paint after reload');
  await page.tap('#tabbar >> text=Settings');
  await page.waitForSelector('#settings-root .settings-section');
  const before = await page.evaluate(() => new Promise((r) => { const q = indexedDB.open('drink-log'); q.onsuccess = () => { const g = q.result.transaction('drinks').objectStore('drinks').getAll(); g.onsuccess = () => r(g.result.sort((a, b) => a.id.localeCompare(b.id))); }; }));
  const [download] = await Promise.all([page.waitForEvent('download'), page.tap('text=Export JSON')]);
  const exportPath = await download.path();
  const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  check(exported.drinks.length === 3 && exported.profile && exported.settings, 'export contains drinks, profile and settings');

  await page.tap('text=Delete all data');
  await page.waitForSelector('#view-onboarding:not([hidden])');
  check((await page.evaluate(() => localStorage.length)) === 0, 'delete all clears profile and settings');

  const exportFile = path.join(path.dirname(exportPath), 'export.json');
  fs.copyFileSync(exportPath, exportFile);
  await page.setInputFiles('#ob-file', exportFile);
  await page.waitForSelector('#view-log:not([hidden])');
  const after = await page.evaluate(() => new Promise((r) => { const q = indexedDB.open('drink-log'); q.onsuccess = () => { const g = q.result.transaction('drinks').objectStore('drinks').getAll(); g.onsuccess = () => r(g.result.sort((a, b) => a.id.localeCompare(b.id))); }; }));
  check(JSON.stringify(after) === JSON.stringify(before), 'export → delete all → import restores the same log');
  check((await page.$$('#today-list li')).length === 3, 'restored drinks show on the log screen');
  check(await page.evaluate(() => document.documentElement.dataset.accent === 'violet'), 'import restores appearance');
  check((await links())[1] === 'icons/home/beer-rose-graphite/manifest.json', 'import restores the home icon choice');
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('drinklog.settings')); s.appearance = { accent: 'blue', font: 'modern', homeIcon: 'glass-blue-gradient' }; localStorage.setItem('drinklog.settings', JSON.stringify(s)); });

  // Offline
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('#view-log:not([hidden])');
  check(true, 'app opens offline after first load');
  check((await page.$$('#today-list li')).length === 3, 'offline: log still shows stored drinks');
  await ctx.setOffline(false);

  // Punch: build with the dial, save, then log a cup from the saved punch
  await page.tap('#tabbar >> text=Log');
  await page.tap('button[data-type="punch"]');
  await page.waitForSelector('#punch-new');
  await page.tap('#punch-new');
  await page.waitForSelector('.wheel-item[aria-selected="true"]');
  check((await page.textContent('.wheel-item[aria-selected="true"] .wheel-label')) === 'Vodka', 'dial starts on vodka');
  check((await page.inputValue('#punch-strength')) === '40', 'dial fills in ABV');
  await page.tap('.segmented[aria-label="Strength as"] >> text=Proof');
  check((await page.inputValue('#punch-strength')) === '80', 'proof toggle converts 40% to 80 proof');
  await page.tap('.segmented[aria-label="Strength as"] >> text=ABV %');
  await page.fill('#punch-amount', '1');
  await page.tap('.chip[data-value="bottle"]');
  await page.tap('#punch-add');
  await page.evaluate(() => {
    const l = document.querySelector('.wheel-list');
    const i = [...l.querySelectorAll('.wheel-item')].findIndex((x) => x.textContent.startsWith('Juice'));
    l.scrollTop = i * 44;
    l.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(300);
  check((await page.textContent('.wheel-item[aria-selected="true"] .wheel-label')) === 'Juice', 'spinning the dial selects juice');
  await page.fill('#punch-amount', '2.25');
  await page.tap('.chip[data-value="L"]');
  await page.tap('#punch-add');
  check((await page.textContent('#punch-abv')) === '10%', 'one bottle of vodka + 2.25 L juice = 10% punch');
  await noHScroll('punch builder');
  await shot('11-punch-builder');
  await page.fill('#punch-name', 'Test punch');
  await page.tap('#punch-save');
  await page.waitForSelector('.punch-log');
  check((await page.textContent('.punch-list')).includes('Test punch'), 'saved punch is listed');
  await shot('12-punch-list');
  await page.tap('.punch-log');
  await page.waitForSelector('.sheet-subtitle');
  check((await page.inputValue('#sheet-abv')) === '10', 'saved punch fills in its ABV');
  await page.tap('#sheet .preset-btn >> text=8 oz');
  await page.waitForSelector('#toast:not([hidden])');
  const punchRow = await page.textContent('#today-list li:first-child');
  check(punchRow.includes('Punch') && punchRow.includes('Test punch') && punchRow.includes('1.3'), `cup of punch logged with name and 1.3 std (${punchRow.replace(/\s+/g, ' ').trim()})`);
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('drinklog.settings')).punches.length === 1), 'saved punch stored in settings');

  // Dark mode render
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.tap('#tabbar >> text=Calendar');
  await shot('09-calendar-dark');
  await page.tap('#tabbar >> text=Curve');
  await shot('10-curve-dark');

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);

  // Install steps per browser: Chrome on iPhone and Chrome on Android get their own instructions
  const iosChromeUA = devices['iPhone 13'].userAgent.replace(/Version\/[\d.]+/, 'CriOS/120.0.6099.119');
  for (const [label, opts, expect] of [
    ['Chrome on iPhone', { ...devices['iPhone 13'], userAgent: iosChromeUA }, 'In Chrome, tap Share'],
    ['Chrome on Android', devices['Pixel 7'], 'In Chrome, tap ⋮'],
  ]) {
    const c = await browser.newContext({ ...opts, serviceWorkers: 'block' });
    const p = await c.newPage();
    await p.goto(url);
    await p.waitForSelector('#view-onboarding:not([hidden])');
    const text = await p.textContent('#ob-install');
    check(text.includes(expect) && (await p.isVisible('#ob-install .home-icon-picker')), `${label}: install steps + icon picker shown`);
    await c.close();
  }
  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
