# Drink Log

An installable web app (PWA) for logging drinks quickly from a phone home screen, with an estimated blood alcohol curve and a calendar of drinking and drink-free days. It has no accounts and no server: each person's data stays in their own browser storage.

> This is a rough estimate. Food, pace, medications and individual metabolism change real blood alcohol levels. Do not use it to decide whether you are safe to drive.

## Files

```
index.html            App shell: all four screens, dialogs, tab bar
css/app.css           Blue theme, light and dark (follows the system)
js/calc.js            Pure formulas: grams, standard drinks, Watson TBW, BAC simulation, sessions, 4 am day keys
js/db.js              IndexedDB wrapper for the drink log
js/store.js           localStorage for profile and settings, default presets
js/icons.js           Minimal line icons for the five drink types (SVG paths, currentColor)
js/app.js             UI
sw.js                 Service worker: precaches the app so it opens offline
manifest.json         PWA manifest (standalone, icons, theme color)
icons/                default app icon (plain glass, blue gradient): icon.svg + PNGs (192, 512, maskable 512, apple-touch 180)
icons/home/<glass>-<color>-<style>/  30 home-screen icon sets, each with its 4 PNGs and its own manifest.json
fonts/                Nunito (rounded font fallback for non-Apple devices) + its OFL license
tests/calc.test.js    Unit tests for js/calc.js (node --test)
tests/e2e.smoke.cjs   Browser check of the acceptance list (Playwright, iPhone emulation)
tools/render-icons.cjs  Renders the default icons and all 30 home-screen sets from the glyphs in js/icons.js
                        (node tools/render-icons.cjs, needs Playwright)
```

There is no build step and there are no dependencies at runtime.

## Run and test

```sh
npm test                 # unit tests for the formulas (Node 18+)
npm start                # serves on http://localhost:8080 (python3 http.server)
node tests/e2e.smoke.cjs [screenshot-dir]   # needs the playwright package + Chromium
```

Service workers need HTTPS or `localhost`, so test install and offline from `localhost` or the deployed site.

## Deploy

Any static HTTPS host works. All paths are relative, so the app also works from a subpath such as `https://<user>.github.io/drink-log/`.

**GitHub Pages:** push this folder to a repository, then Settings → Pages → Deploy from a branch → `main` / root.

**Netlify:** drag the folder onto app.netlify.com/drop, or connect the repository with no build command and publish directory `.`.

**When you change any file, bump `VERSION` in `sw.js`.** Installed copies pick up the new version on the next launch after that (the service worker serves the cached app first, then updates in the background).

## Installing on a phone

- **iPhone:** open the URL in Safari → Share → Add to Home Screen → open from the new icon. On iOS the home-screen app has its own storage, separate from Safari, so set up the profile *after* installing. The onboarding screen says this when it is opened in Safari.
- **Android (Chrome):** use the Install prompt, the "Install app" button in onboarding or Settings, or menu → Add to Home screen.

Logging from the home screen is three taps: the icon, the drink type, the amount.

## How the estimate works

All in `js/calc.js`, covered by `tests/calc.test.js`:

- `grams = volume_mL × ABV/100 × 0.789`; `standard drinks (US) = grams / 14`
- Watson total body water (liters), male: `2.447 − 0.09516·age + 0.1074·height_cm + 0.3362·weight_kg`; female: `−2.097 + 0.1069·height_cm + 0.2466·weight_kg`
- Peak contribution of one drink (g/dL): `grams × 0.806 / (TBW × 10)`
- Each drink absorbs linearly over 30 minutes (setting). Elimination is 0.015 g/dL per hour (setting), applied only while BAC is above zero. The model steps one minute at a time from the first drink of a session and floors at zero.
- A **session** starts with a drink and ends when the estimate returns to zero; any drink logged before then joins it. The Curve screen shows the current session (or the latest one), and ‹ › browse earlier sessions.

Sanity check (tested): 80 kg, 180 cm, 40-year-old male → TBW 44.87 L; one 14 g drink peaks at 0.0251 before elimination, 0.0176 with elimination, and is back to zero after about 101 minutes.

## Data

```
Drink    { id, timestamp (ISO 8601, UTC), type, volume_mL, abv, grams, note? }       IndexedDB "drink-log" / "drinks"
Profile  { age, sex, weight_kg, height_cm, units: "us" | "metric" }                  localStorage "drinklog.profile"
Settings { absorption_min, elimination_per_hr, presets[], default_abv{}, tracking_start }  localStorage "drinklog.settings"
```

Volumes are always stored in mL and weights and heights in kg and cm; the units setting only changes display and input. `navigator.storage.persist()` is requested on first run, and Settings shows whether it was granted.

**Export** writes all three as one JSON file (on phones through the share sheet, so it can go to Files, AirDrop, email). **Import** replaces everything on the device with the file's contents, after a confirmation. It is available in Settings and on the first-run screen, so a backup can be restored straight after "Delete all data".

## Decisions made where the spec left room

- **Default ABV is per type** (`default_abv` in Settings), not per preset. The amount sheet has one ABV control that applies to whichever amount you tap. "Other" has no default and asks each time; you can set one in Settings.
- **Cocktail presets** store the spirit volume (1.5 oz or 3 oz at 40%), and are labelled "Single" and "Double".
- **"Had this earlier"** is a row of chips on the amount sheet: Now, 15 min, 30 min, 1 hr, 2 hr ago, or Pick time…. Choose one, then tap the amount.
- **Undo** stays on screen for 8 seconds after each log. Deleting an entry also offers Undo.
- **Calendar:** days before the first day of tracking (first-run date or earliest logged drink) are shown as untracked, not green, so a new user's past is not counted as drink-free. Drinking days use five blue steps: ≤1, ≤2, ≤4, ≤6 and more than 6 standard drinks. Each cell also shows its number (or ✓), so colour is never the only cue. Tapping a day lists its entries for editing and has "Add a drink to this day" for backfilling.
- **Today's count** on the Log screen uses the same 4:00 am boundary as the calendar.
- **Curve:** the solid line is the estimate so far and the dashed line is the projection. Dots on the baseline mark drinks. Touch and drag for time and value.
- **Appearance (Settings):** three colors (Blue, Violet, Rose) and three fonts (Modern = system font; Rounded = SF Pro Rounded on Apple devices, bundled Nunito elsewhere; Classic = serif headings and numbers). The color drives buttons, the curve and the calendar's drinking-day shades. Green and teal are not offered because green means a drink-free day. Light and dark follow the phone. The choice is stored in Settings, so it is included in exports, and an inline script in `index.html` applies it before first paint.
- **Home-screen icon (Settings → Appearance, and the “Add to Home Screen first” note):** pick a glass (Glass, Beer mug, Wine, Martini, Punch), a color (Blue, Violet, Rose) and a style (Gradient = white glass on color; Graphite = colored glass on charcoal), with a live preview. The choice swaps `<link rel="apple-touch-icon">` (Safari reads it at Add to Home Screen) and `<link rel="manifest">` to `icons/home/<id>/manifest.json` (Chrome reads it at install). Every variant manifest keeps `id: "./"` and points `start_url`/`scope` back at the app root, so it is the same app whichever icon you pick. The icon is fixed once installed: to change it, export, pick again in the browser, re-add to the Home Screen and import (on iPhone, removing the old icon deletes its data, so export first). Variant images are not precached; only the ones you preview are fetched.
- **Install steps per browser:** the “Add to Home Screen first” note gives separate steps for Safari on iPhone, Chrome on iPhone (Share → Add to Home Screen), other iPhone browsers, Chrome on Android (⋮ → Add to Home screen → Install) and other Android browsers; on desktop it shows Chrome's Install button when offered.
- **Punch (batch calculator):** the sixth Log button. Build a batch by spinning a dial of common punch ingredients (spirits first, then wine, beer and cider, then 0% mixers), entering each amount in oz, cups, 750 mL bottles, mL or L, and its strength as ABV or US proof (proof = 2 × ABV). The app shows the punch's ABV, batch size, total standard drinks, standard drinks per 8 oz / 250 mL cup and roughly how many cups it makes (`mixStrength()` in `calc.js`, volumes treated as additive). Saved punches live in `settings.punches` (so they are exported) and appear under Punch: tap one, then a cup size, and the cup is logged as type `punch` with the punch's ABV and its name as the note. Ice melt is not modelled; add it as "Water / ice" if you want it counted.
- **Profile validation:** age 15–120, weight 25–350 kg, height 100–250 cm.

## Open items (from the brief)

- More feature ideas from the owner.
- Weekly totals against drinking guidelines. `dailyTotals()` in `calc.js` already gives what this needs.
- Native iOS version with an interactive widget.
