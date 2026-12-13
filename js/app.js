import * as C from './calc.js';
import * as db from './db.js';
import * as store from './store.js';
import { drinkIcon, lineIcon, UI_ICON_PATHS, HOME_GLYPHS, HOME_GLYPH_PATHS } from './icons.js';

const APP_VERSION = '1.5.3';
const SAFETY_TEXT =
  'This is a rough estimate. Food, pace, medications and individual metabolism change real blood alcohol levels. Do not use it to decide whether you are safe to drive.';

const TYPES = {
  beer: { label: 'Beer' },
  wine: { label: 'Wine' },
  spirits: { label: 'Spirits' },
  cocktail: { label: 'Cocktail' },
  other: { label: 'Other' },
  punch: { label: 'Punch' },
};
const TIME_CHIPS = [
  [0, 'Now'],
  [15, '15 min ago'],
  [30, '30 min ago'],
  [60, '1 hr ago'],
  [120, '2 hr ago'],
];
const MIN = 60_000;

const state = {
  profile: null,
  settings: null,
  drinks: [], // sorted by timestamp, oldest first
  rev: 0,
  view: 'log',
  calMonth: null, // { y, m } with m 1-12
  sessionIdx: null, // null = latest
  sheet: null,
  editing: null,
  dayKey: null,
  installPrompt: null,
};

// ---------- DOM helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : String(c));
  }
  return e;
}

// replaceChildren that skips null/false slots (optional pieces of a layout)
function setKids(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}

const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, text) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

// ---------- Formatting ----------
const isMetric = () => state.profile?.units === 'metric';
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const volUnit = () => (isMetric() ? 'mL' : 'oz');
const volToUser = (mL) => (isMetric() ? Math.round(mL) : round(C.mlToOz(mL), 1));
const userToMl = (v) => (isMetric() ? v : C.ozToMl(v));
const fmtVol = (mL) => `${volToUser(mL)} ${volUnit()}`;
const fmtStd = (n) => n.toFixed(1);
const fmtBAC = (b) => b.toFixed(3);
const fmtAbv = (a) => `${round(a, 1)}%`;
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function fmtWhen(t, now = Date.now()) {
  const sameDay = new Date(t).toDateString() === new Date(now).toDateString();
  if (sameDay) return fmtTime(t);
  const diffDays = Math.abs(t - now) / 86_400_000;
  const opts = diffDays < 6 ? { weekday: 'short' } : { month: 'short', day: 'numeric' };
  return `${new Date(t).toLocaleDateString([], opts)} ${fmtTime(t)}`;
}

function fmtDayKey(key, opts = { weekday: 'long', month: 'short', day: 'numeric' }) {
  const { y, m, d } = C.parseKey(key);
  return new Date(y, m - 1, d, 12).toLocaleDateString([], opts);
}

function toLocalInput(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const num = (v) => {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

const uuid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15) >> 0;
        return (c === 'x' ? r : (r & 3) | 8).toString(16);
      });

// ---------- Data ----------
const timeOf = (d) => Date.parse(d.timestamp);
const sortDrinks = () => state.drinks.sort((a, b) => timeOf(a) - timeOf(b));

function makeDrink({ id, type, volume_mL, abv, time, note }) {
  const d = {
    id: id || uuid(),
    timestamp: new Date(time).toISOString(),
    type,
    volume_mL: round(volume_mL, 2),
    abv: round(abv, 2),
    grams: round(C.alcoholGrams(volume_mL, abv), 3),
  };
  if (note && note.trim()) d.note = note.trim();
  return d;
}

function changed() {
  state.rev++;
  renderAll();
}

async function saveDrink(d) {
  const i = state.drinks.findIndex((x) => x.id === d.id);
  if (i >= 0) state.drinks[i] = d;
  else state.drinks.push(d);
  sortDrinks();
  changed();
  try {
    await db.put(d);
  } catch (err) {
    showToast('Could not save to storage: ' + err.message);
  }
}

async function deleteDrink(id) {
  state.drinks = state.drinks.filter((d) => d.id !== id);
  changed();
  try {
    await db.remove(id);
  } catch (err) {
    showToast('Could not delete from storage: ' + err.message);
  }
}

function bacParams() {
  return {
    tbw: C.totalBodyWater(state.profile || {}),
    absorption_min: state.settings.absorption_min,
    elimination_per_hr: state.settings.elimination_per_hr,
  };
}

let sessionCache = { key: null, value: [] };
function sessions() {
  const p = bacParams();
  const key = `${state.rev}|${p.tbw}|${p.absorption_min}|${p.elimination_per_hr}`;
  if (sessionCache.key !== key) sessionCache = { key, value: C.splitSessions(state.drinks, p) };
  return sessionCache.value;
}

let totalsCache = { rev: -1, value: new Map() };
function totals() {
  if (totalsCache.rev !== state.rev) totalsCache = { rev: state.rev, value: C.dailyTotals(state.drinks) };
  return totalsCache.value;
}

const drinksOnDay = (key) => state.drinks.filter((d) => C.dayKey(timeOf(d)) === key);
const presetsFor = (type) => state.settings.presets.filter((p) => p.type === type);

// ---------- Views ----------
function showView(name) {
  state.view = name;
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  $('#tabbar').hidden = name === 'onboarding';
  for (const b of document.querySelectorAll('#tabbar button')) {
    if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (name === 'curve') state.sessionIdx = null;
  if (name === 'settings') renderSettings();
  renderAll();
  window.scrollTo(0, 0);
}

function renderAll() {
  if (state.view === 'log') renderLog();
  if (state.view === 'curve') renderCurve();
  if (state.view === 'calendar') renderCalendar();
  if ($('#day-dialog').open) renderDay();
}

function entryRow(d, { showDay = false } = {}) {
  const t = timeOf(d);
  const std = C.standardDrinks(d.grams);
  const type = TYPES[d.type] || TYPES.other;
  return h('li', null,
    h('button', { type: 'button', class: 'entry', onclick: () => openEdit(d), 'aria-label': `Edit ${type.label} at ${fmtTime(t)}` },
      h('span', { class: 'entry-icon', 'aria-hidden': 'true' }, drinkIcon(TYPES[d.type] ? d.type : 'other')),
      h('span', { class: 'entry-main' },
        h('span', { class: 'entry-title' }, `${showDay ? fmtWhen(t) : fmtTime(t)} · ${type.label}`),
        h('span', { class: 'entry-sub', style: 'display:block' }, `${fmtVol(d.volume_mL)}${d.type === 'cocktail' ? ' spirit' : ''} at ${fmtAbv(d.abv)}${d.note ? ' · ' + d.note : ''}`),
      ),
      h('span', { class: 'entry-std' }, fmtStd(std), h('small', null, 'std')),
    ),
  );
}

// ---------- Log ----------
function renderLog() {
  const now = Date.now();
  const today = drinksOnDay(C.dayKey(now));
  const grams = today.reduce((a, d) => a + d.grams, 0);
  $('#today-std').textContent = fmtStd(C.standardDrinks(grams));
  $('#today-count').textContent = today.length
    ? `${today.length} drink${today.length === 1 ? '' : 's'}`
    : 'No drinks yet';

  const st = C.statusAt(sessions(), now);
  $('#now-bac').textContent = fmtBAC(st.bac);
  let note = 'Estimate';
  if (st.active) {
    note = st.zeroTime ? `Back to 0.00 about ${fmtTime(st.zeroTime)}` : 'Not returning to 0 (check settings)';
  }
  $('#now-bac-note').textContent = note;

  const list = $('#today-list');
  list.replaceChildren(...today.slice().reverse().map((d) => entryRow(d)));
  $('#today-empty').hidden = today.length > 0;
}

// ---------- Amount sheet ----------
function openSheet(type, opts = {}) {
  if (type === 'punch' && !opts.punch) { openPunchList(); return; }
  const abv = opts.punch ? opts.punch.abv : state.settings.default_abv[type];
  state.sheet = {
    type,
    note: opts.punch ? opts.punch.name : '',
    subtitle: opts.punch ? `${opts.punch.name} · ${fmtAbv(opts.punch.abv)}` : '',
    fromPunchList: Boolean(opts.punch),
    abv: abv == null ? '' : String(abv),
    offsetMin: 0,
    pickedTime: null,
    picking: false,
    customOpen: type === 'other' || presetsFor(type).length === 0,
  };
  renderSheet();
  if (!$('#sheet').open) $('#sheet').showModal();
  // Keep focus off inputs so the iPhone keyboard does not pop up.
  $('#sheet-close')?.focus();
}

function sheetTime() {
  const sh = state.sheet;
  if (sh.picking && sh.pickedTime) return Math.min(sh.pickedTime, Date.now());
  return Date.now() - sh.offsetMin * MIN;
}

function renderSheet() {
  const sh = state.sheet;
  const type = TYPES[sh.type];
  const body = $('#sheet-body');

  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'When' },
    TIME_CHIPS.map(([mins, label]) =>
      h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(!sh.picking && sh.offsetMin === mins),
        onclick: () => { sh.picking = false; sh.offsetMin = mins; renderSheet(); },
      }, label)),
    h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(sh.picking),
      onclick: () => { sh.picking = true; sh.pickedTime = sh.pickedTime || Date.now() - 60 * MIN; renderSheet(); },
    }, 'Pick time…'),
  );
  const picker = sh.picking
    ? h('input', {
        type: 'datetime-local', class: 'sheet-time', 'aria-label': 'Time of drink',
        value: toLocalInput(sh.pickedTime), max: toLocalInput(Date.now()),
        onchange: (e) => { const t = new Date(e.target.value).getTime(); if (Number.isFinite(t)) sh.pickedTime = t; },
      })
    : null;

  const abvInput = h('input', {
    type: 'number', inputmode: 'decimal', min: '0', max: '100', step: 'any', id: 'sheet-abv',
    value: sh.abv, 'aria-label': 'ABV percent', placeholder: '—',
    oninput: (e) => { sh.abv = e.target.value; e.target.removeAttribute('aria-invalid'); updatePresetStd(); },
  });
  const step = (delta) => {
    const cur = num(sh.abv);
    const next = Math.min(100, Math.max(0.5, round((Number.isFinite(cur) ? cur : 0) + delta, 1)));
    sh.abv = String(next);
    abvInput.value = sh.abv;
    abvInput.removeAttribute('aria-invalid');
    updatePresetStd();
  };

  const presets = presetsFor(sh.type);
  const presetGrid = presets.length
    ? h('div', { class: 'preset-grid' }, presets.map((p) =>
        h('button', {
          type: 'button', class: 'preset-btn', 'data-ml': p.volume_mL,
          onclick: () => logFromSheet(p.volume_mL),
        },
          h('span', { class: 'preset-main' }, p.label || fmtVol(p.volume_mL)),
          h('span', { class: 'preset-sub' }, p.label ? `${fmtVol(p.volume_mL)}${sh.type === 'cocktail' ? ' spirit' : ''}` : type.label),
          h('span', { class: 'preset-sub preset-std' }, ''),
        )))
    : null;

  const customVol = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', id: 'sheet-vol', 'aria-label': `Amount in ${volUnit()}` });
  const customNote = h('input', { type: 'text', maxlength: '200', id: 'sheet-note', 'aria-label': 'Note', placeholder: 'Note (optional)', autocomplete: 'off' });
  const custom = sh.customOpen
    ? h('div', { class: 'custom-box sheet-row' },
        h('div', { class: 'sheet-row-label' }, 'Custom amount'),
        h('div', { class: 'inline-inputs' }, customVol, h('span', { class: 'suffix' }, volUnit())),
        h('div', { style: 'margin-top:8px' }, customNote),
        h('button', {
          type: 'button', class: 'btn primary block',
          onclick: () => {
            const v = num(customVol.value);
            if (!(v > 0)) { customVol.setAttribute('aria-invalid', 'true'); customVol.focus(); return; }
            logFromSheet(userToMl(v), customNote.value);
          },
        }, 'Log it'))
    : h('button', { type: 'button', class: 'link-btn', onclick: () => { sh.customOpen = true; renderSheet(); $('#sheet-vol')?.focus(); } }, 'Custom amount…');

  setKids(body,
    sheetHead(sh.type, type.label, { back: sh.fromPunchList ? openPunchList : null }),
    sh.subtitle ? h('p', { class: 'sheet-subtitle' }, sh.subtitle) : null,
    h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'When'), chips, picker),
    h('div', { class: 'sheet-row' },
      h('div', { class: 'sheet-row-label' }, 'ABV'),
      h('div', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': 'Lower ABV', onclick: () => step(-0.5) }, '−'),
        abvInput,
        h('span', { class: 'suffix' }, '%'),
        h('button', { type: 'button', 'aria-label': 'Raise ABV', onclick: () => step(0.5) }, '+'))),
    presetGrid ? h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'Amount: tap to log'), presetGrid) : null,
    h('div', { class: 'sheet-row' }, custom),
  );
  updatePresetStd();
}

function updatePresetStd() {
  const abv = num(state.sheet?.abv);
  for (const btn of document.querySelectorAll('#sheet .preset-btn')) {
    const ml = Number(btn.dataset.ml);
    $('.preset-std', btn).textContent = abv > 0 ? `${fmtStd(C.standardDrinks(C.alcoholGrams(ml, abv)))} std` : '';
  }
}

async function logFromSheet(volume_mL, note) {
  const sh = state.sheet;
  const abv = num(sh.abv);
  if (!(abv > 0 && abv <= 100)) {
    const inp = $('#sheet-abv');
    inp.setAttribute('aria-invalid', 'true');
    inp.focus();
    return;
  }
  const d = makeDrink({ type: sh.type, volume_mL, abv, time: sheetTime(), note: note || sh.note });
  $('#sheet').close();
  await saveDrink(d);
  const std = fmtStd(C.standardDrinks(d.grams));
  showToast(`Logged ${TYPES[d.type].label.toLowerCase()}, ${fmtVol(d.volume_mL)} · ${std} std`, () => {
    deleteDrink(d.id);
    showToast('Removed');
  });
}

// ---------- Sheet header (shared) ----------
function sheetHead(iconType, title, { back } = {}) {
  return h('div', { class: 'dialog-head' },
    h('h2', { id: 'sheet-title' },
      back
        ? h('button', { type: 'button', class: 'icon-btn back-btn', 'aria-label': 'Back', onclick: back }, '‹')
        : h('span', { class: 'sheet-icon', 'aria-hidden': 'true' }, drinkIcon(iconType)),
      title),
    h('button', { type: 'button', class: 'icon-btn', id: 'sheet-close', 'aria-label': 'Close', onclick: () => $('#sheet').close() }, '×'));
}

// ---------- Dial (wheel picker) ----------
const WHEEL_ROW = 44;
const WHEEL_VISIBLE = 5;

function wheelPicker(items, index, onChange, label) {
  const list = h('div', {
    class: 'wheel-list', role: 'listbox', tabindex: '0', 'aria-label': label,
    style: `height:${WHEEL_ROW * WHEEL_VISIBLE}px`,
  });
  const pad = () => h('div', { class: 'wheel-pad', style: `height:${WHEEL_ROW * Math.floor(WHEEL_VISIBLE / 2)}px`, 'aria-hidden': 'true' });
  const opts = items.map((it, i) =>
    h('div', { class: 'wheel-item', role: 'option', id: `wheel-opt-${i}`, 'aria-selected': 'false', onclick: () => scrollToIndex(i, true) },
      h('span', { class: 'wheel-label' }, it.label),
      h('span', { class: 'wheel-abv' }, it.abv ? fmtAbv(it.abv) : 'mixer')));
  list.append(pad(), ...opts, pad());

  let current = -1;
  const select = (i) => {
    i = Math.max(0, Math.min(items.length - 1, i));
    if (i === current) return;
    current = i;
    opts.forEach((o, k) => o.setAttribute('aria-selected', String(k === i)));
    list.setAttribute('aria-activedescendant', `wheel-opt-${i}`);
    onChange(i);
  };
  const scrollToIndex = (i, smooth) => list.scrollTo({ top: i * WHEEL_ROW, behavior: smooth ? 'smooth' : 'auto' });
  const paint = () => {
    const c = list.scrollTop / WHEEL_ROW;
    opts.forEach((o, k) => {
      const d = k - c;
      if (Math.abs(d) > 3.5) return;
      const ad = Math.min(Math.abs(d), 3);
      o.style.transform = `perspective(500px) rotateX(${(-d * 16).toFixed(1)}deg) scale(${(1 - ad * 0.05).toFixed(3)})`;
      o.style.opacity = String(1 - ad * 0.26);
    });
  };
  let settle = 0;
  let frame = 0;
  list.addEventListener('scroll', () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
    clearTimeout(settle);
    settle = setTimeout(() => select(Math.round(list.scrollTop / WHEEL_ROW)), 80);
  });
  list.addEventListener('keydown', (e) => {
    const map = { ArrowDown: 1, ArrowUp: -1, PageDown: 4, PageUp: -4 };
    if (e.key in map) { e.preventDefault(); scrollToIndex(Math.max(0, Math.min(items.length - 1, current + map[e.key])), true); }
    if (e.key === 'Home') { e.preventDefault(); scrollToIndex(0, true); }
    if (e.key === 'End') { e.preventDefault(); scrollToIndex(items.length - 1, true); }
  });
  requestAnimationFrame(() => { scrollToIndex(index, false); paint(); select(index); });
  return h('div', { class: 'wheel' }, h('div', { class: 'wheel-band', 'aria-hidden': 'true' }), list);
}

// ---------- Punch (batch calculator) ----------
const PUNCH_INGREDIENTS = [
  ['Vodka', 40], ['White rum', 40], ['Dark rum', 40], ['Spiced rum', 35], ['Overproof rum', 75.5],
  ['Gin', 40], ['Tequila', 40], ['Whiskey', 40], ['Bourbon', 45], ['Brandy', 40],
  ['Triple sec', 30], ['Schnapps', 20], ['Liqueur', 20], ['Grain alcohol', 95],
  ['Sparkling wine', 12], ['White wine', 12], ['Red wine', 13.5], ['Rosé', 12],
  ['Beer', 5], ['Hard cider', 5], ['Hard seltzer', 5],
  ['Juice', 0], ['Soda', 0], ['Lemonade', 0], ['Water / ice', 0],
].map(([label, abv]) => ({ label, abv }));

const PUNCH_UNITS = {
  oz: { one: 'oz', many: 'oz', mL: C.ML_PER_US_FL_OZ },
  cup: { one: 'cup', many: 'cups', mL: C.ML_PER_US_CUP },
  bottle: { one: 'bottle', many: 'bottles', mL: 750 },
  mL: { one: 'mL', many: 'mL', mL: 1 },
  L: { one: 'L', many: 'L', mL: 1000 },
};

const cupMl = () => (isMetric() ? 250 : C.ozToMl(8));
const cupLabel = () => (isMetric() ? '250 mL cup' : '8 oz cup');
const fmtNum = (n) => String(round(n, 2));
const fmtAmount = (i) => {
  const u = PUNCH_UNITS[i.unit] || PUNCH_UNITS.mL;
  return `${fmtNum(i.amount)} ${i.amount === 1 ? u.one : u.many}${i.unit === 'bottle' ? ' (750 mL)' : ''}`;
};
const fmtBatch = (mL) => (isMetric()
  ? `${round(mL / 1000, 2)} L`
  : `${Math.round(C.mlToOz(mL))} oz · ${round(mL / 1000, 1)} L`);
const stdPerCup = (abv) => C.standardDrinks(C.alcoholGrams(cupMl(), abv));

function openPunchList() {
  state.sheet = { mode: 'punch-list' };
  const punches = state.settings.punches || [];
  const rows = punches.map((p) =>
    h('li', { class: 'punch-item' },
      h('button', { type: 'button', class: 'punch-log', onclick: () => openSheet('punch', { punch: p }) },
        h('span', { class: 'entry-icon', 'aria-hidden': 'true' }, drinkIcon('punch')),
        h('span', { class: 'entry-main' },
          h('span', { class: 'entry-title', style: 'display:block' }, p.name),
          h('span', { class: 'entry-sub', style: 'display:block' }, `${fmtAbv(p.abv)} · ${fmtStd(stdPerCup(p.abv))} std per ${cupLabel()}`))),
      h('button', { type: 'button', class: 'icon-btn punch-edit', 'aria-label': `Edit ${p.name}`, onclick: () => openPunchBuilder(p) }, lineIcon(UI_ICON_PATHS.edit))));
  setKids($('#sheet-body'),
    sheetHead('punch', 'Punch'),
    punches.length
      ? h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'Saved punches: tap to log a cup'), h('ul', { class: 'entry-list punch-list' }, rows))
      : h('p', { class: 'hint sheet-row' }, 'Mixing a big batch? Add each bottle and mixer once and the app works out how strong a cup is. Save it, then log cups with two taps.'),
    h('button', { type: 'button', class: 'btn primary block', id: 'punch-new', onclick: () => openPunchBuilder(null) }, '+ New punch'),
  );
  if (!$('#sheet').open) $('#sheet').showModal();
  $('#sheet-close')?.focus();
}

function openPunchBuilder(existing) {
  state.sheet = {
    mode: 'punch-builder',
    punch: {
      id: existing?.id || null,
      name: existing?.name || '',
      ingredients: existing ? existing.ingredients.map((i) => ({ ...i })) : [],
      pick: 0,
      unit: isMetric() ? 'mL' : 'oz',
      strengthMode: 'abv',
    },
  };
  renderPunchBuilder();
  if (!$('#sheet').open) $('#sheet').showModal();
}

function renderPunchBuilder() {
  const pb = state.sheet.punch;

  const strength = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', id: 'punch-strength', 'aria-label': 'Strength' });
  const showStrength = (abv) => { strength.value = fmtNum(pb.strengthMode === 'proof' ? C.abvToProof(abv) : abv); };
  const wheel = wheelPicker(PUNCH_INGREDIENTS, pb.pick, (i) => {
    pb.pick = i;
    showStrength(PUNCH_INGREDIENTS[i].abv);
    strength.removeAttribute('aria-invalid');
  }, 'Ingredient');

  const amount = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', id: 'punch-amount', 'aria-label': 'Amount', placeholder: 'Amount' });
  const toggleGroup = (cls, label, options, current, onPick) => {
    const group = h('div', { class: cls, role: 'group', 'aria-label': label });
    for (const [value, text] of options) {
      group.append(h('button', {
        type: 'button', class: cls.startsWith('chips') ? 'chip' : null, 'data-value': value, 'aria-pressed': String(current === value),
        onclick: () => {
          for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.value === value));
          onPick(value);
        },
      }, text));
    }
    return group;
  };
  const unitChips = toggleGroup('chips unit-chips', 'Unit',
    Object.entries(PUNCH_UNITS).map(([k, u]) => [k, u.many]),
    pb.unit, (v) => { pb.unit = v; });
  const strengthToggle = toggleGroup('segmented', 'Strength as', [['abv', 'ABV %'], ['proof', 'Proof']], pb.strengthMode, (v) => {
    if (v === pb.strengthMode) return;
    const val = num(strength.value);
    pb.strengthMode = v;
    if (Number.isFinite(val)) strength.value = fmtNum(v === 'proof' ? C.abvToProof(val) : C.proofToAbv(val));
  });

  const bowl = h('ul', { class: 'entry-list bowl-list', 'aria-label': 'In the bowl' });
  const result = h('div', { class: 'punch-result', 'aria-live': 'polite' });
  const nameInput = h('input', { type: 'text', maxlength: '40', id: 'punch-name', placeholder: 'e.g. Holiday punch', value: pb.name, autocomplete: 'off', oninput: (e) => { pb.name = e.target.value; } });
  const error = h('p', { class: 'error', role: 'alert', hidden: true });

  const update = () => {
    bowl.replaceChildren(...pb.ingredients.map((ing, i) =>
      h('li', null, h('div', { class: 'bowl-row' },
        h('span', { class: 'entry-main' },
          h('span', { class: 'entry-title', style: 'display:block' }, ing.label),
          h('span', { class: 'entry-sub', style: 'display:block' }, `${fmtAmount(ing)} · ${ing.abv > 0 ? fmtAbv(ing.abv) : 'mixer'}`)),
        h('button', { type: 'button', class: 'icon-btn bowl-remove', 'aria-label': `Remove ${ing.label}`, onclick: () => { pb.ingredients.splice(i, 1); update(); } }, '×')))));
    const m = C.mixStrength(pb.ingredients);
    if (!pb.ingredients.length) {
      result.replaceChildren(h('p', { class: 'hint' }, 'Spin the dial, enter how much went in, and tap Add. Include mixers like juice and soda: they dilute the punch.'));
      return;
    }
    const fact = (label, value) => h('div', { class: 'punch-fact' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'punch-fact-value' }, value));
    result.replaceChildren(
      h('div', { class: 'punch-strength' },
        h('div', { class: 'stat-label' }, 'Punch strength'),
        h('div', { class: 'punch-abv', id: 'punch-abv' }, fmtAbv(m.abv)),
        h('div', { class: 'stat-note' }, `${Math.round(C.abvToProof(m.abv))} proof`)),
      h('div', { class: 'punch-facts' },
        fact('Batch', fmtBatch(m.total_mL)),
        fact('Whole batch', `${fmtStd(m.std)} std drinks`),
        fact(`Per ${cupLabel()}`, `${fmtStd(stdPerCup(m.abv))} std`),
        fact('Makes about', `${Math.floor(m.total_mL / cupMl())} cups`)),
    );
  };

  const add = () => {
    const amt = num(amount.value);
    const st = num(strength.value);
    const abv = pb.strengthMode === 'proof' ? C.proofToAbv(st) : st;
    amount.removeAttribute('aria-invalid');
    strength.removeAttribute('aria-invalid');
    if (!(amt > 0)) { amount.setAttribute('aria-invalid', 'true'); amount.focus(); return; }
    if (!(abv >= 0 && abv <= 100)) { strength.setAttribute('aria-invalid', 'true'); strength.focus(); return; }
    const ing = PUNCH_INGREDIENTS[pb.pick];
    pb.ingredients.push({ label: ing.label, amount: amt, unit: pb.unit, volume_mL: round(amt * PUNCH_UNITS[pb.unit].mL, 2), abv: round(abv, 2) });
    amount.value = '';
    amount.blur();
    error.hidden = true;
    update();
  };

  const save = () => {
    const m = C.mixStrength(pb.ingredients);
    if (!(m.abv > 0)) {
      error.textContent = 'Add at least one ingredient with alcohol.';
      error.hidden = false;
      return;
    }
    const name = pb.name.trim() || `Punch, ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
    const saved = { id: pb.id || uuid(), name, abv: round(m.abv, 2), ingredients: pb.ingredients, updated: new Date().toISOString() };
    const list = (state.settings.punches || []).filter((p) => p.id !== saved.id);
    state.settings.punches = [saved, ...list];
    store.saveSettings(state.settings);
    showToast(`Saved ${name} · ${fmtAbv(saved.abv)}`);
    openPunchList();
  };

  const remove = () => {
    if (!confirm(`Delete the saved punch “${pb.name}”? Cups you already logged stay in your log.`)) return;
    state.settings.punches = (state.settings.punches || []).filter((p) => p.id !== pb.id);
    store.saveSettings(state.settings);
    openPunchList();
  };

  setKids($('#sheet-body'),
    sheetHead('punch', pb.id ? 'Edit punch' : 'New punch', { back: openPunchList }),
    h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'Ingredient'), wheel),
    h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'Amount'), amount, h('div', { style: 'margin-top:8px' }, unitChips), h('p', { class: 'hint unit-hint' }, 'A bottle is 750 mL, the standard wine and spirits size.')),
    h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'Strength'),
      h('div', { class: 'strength-row' }, strength, strengthToggle)),
    h('button', { type: 'button', class: 'btn secondary block', id: 'punch-add', onclick: add }, 'Add to the bowl'),
    h('div', { class: 'sheet-row' }, h('div', { class: 'sheet-row-label' }, 'In the bowl'), bowl, result),
    h('label', { class: 'field' }, h('span', null, 'Name'), nameInput),
    error,
    h('button', { type: 'button', class: 'btn primary block', id: 'punch-save', onclick: save }, 'Save punch'),
    pb.id ? h('button', { type: 'button', class: 'btn danger block', onclick: remove }, 'Delete this punch') : null,
  );
  update();
  $('#sheet-close')?.focus();
}

// ---------- Toast ----------
let toastTimer = 0;
let toastUndo = null;
function showToast(msg, undo) {
  $('#toast-msg').textContent = msg;
  toastUndo = undo || null;
  $('#toast-undo').hidden = !undo;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 8000 : 3000);
}
function hideToast() {
  $('#toast').hidden = true;
  toastUndo = null;
}

// ---------- Edit dialog ----------
function openEdit(drink, defaults = {}) {
  state.editing = drink || null;
  const d = drink || {
    type: defaults.type || 'beer',
    timestamp: new Date(defaults.time || Date.now()).toISOString(),
    volume_mL: presetsFor(defaults.type || 'beer')[0]?.volume_mL || C.ozToMl(12),
    abv: state.settings.default_abv[defaults.type || 'beer'] ?? '',
  };
  $('#edit-title').textContent = drink ? 'Edit drink' : 'Add drink';
  $('#edit-type').value = d.type;
  $('#edit-time').value = toLocalInput(timeOf(d));
  $('#edit-unit').textContent = volUnit();
  $('#edit-volume').value = d.volume_mL ? volToUser(d.volume_mL) : '';
  $('#edit-abv').value = d.abv ?? '';
  $('#edit-note').value = d.note || '';
  $('#edit-delete').hidden = !drink;
  $('#edit-error').hidden = true;
  for (const i of document.querySelectorAll('#edit-form input')) i.removeAttribute('aria-invalid');
  updateEditStd();
  $('#edit-dialog').showModal();
}

function updateEditStd() {
  const v = num($('#edit-volume').value);
  const abv = num($('#edit-abv').value);
  $('#edit-std').textContent = v > 0 && abv > 0
    ? `${fmtStd(C.standardDrinks(C.alcoholGrams(userToMl(v), abv)))} standard drinks (${round(C.alcoholGrams(userToMl(v), abv), 1)} g alcohol)`
    : '';
}

async function submitEdit(e) {
  e.preventDefault();
  const time = new Date($('#edit-time').value).getTime();
  const vol = num($('#edit-volume').value);
  const abv = num($('#edit-abv').value);
  const bad = [];
  if (!Number.isFinite(time)) bad.push(['#edit-time', 'Enter a time.']);
  if (!(vol > 0)) bad.push(['#edit-volume', 'Enter an amount.']);
  if (!(abv > 0 && abv <= 100)) bad.push(['#edit-abv', 'Enter an ABV between 0 and 100.']);
  for (const i of document.querySelectorAll('#edit-form input')) i.removeAttribute('aria-invalid');
  if (bad.length) {
    for (const [sel] of bad) $(sel).setAttribute('aria-invalid', 'true');
    $('#edit-error').textContent = bad.map((b) => b[1]).join(' ');
    $('#edit-error').hidden = false;
    return;
  }
  const d = makeDrink({
    id: state.editing?.id,
    type: $('#edit-type').value,
    volume_mL: userToMl(vol),
    abv,
    time,
    note: $('#edit-note').value,
  });
  // Keep the exact stored volume if the user did not change the rounded value.
  if (state.editing && volToUser(state.editing.volume_mL) === vol) {
    d.volume_mL = state.editing.volume_mL;
    d.grams = round(C.alcoholGrams(d.volume_mL, d.abv), 3);
  }
  $('#edit-dialog').close();
  await saveDrink(d);
  showToast(state.editing ? 'Saved' : 'Added');
}

async function deleteEditing() {
  const d = state.editing;
  if (!d) return;
  $('#edit-dialog').close();
  await deleteDrink(d.id);
  showToast('Deleted', () => saveDrink(d));
}

// ---------- Day dialog ----------
function openDay(key) {
  state.dayKey = key;
  renderDay();
  $('#day-dialog').showModal();
}

function renderDay() {
  const key = state.dayKey;
  const list = drinksOnDay(key);
  const std = C.standardDrinks(list.reduce((a, d) => a + d.grams, 0));
  $('#day-title').textContent = fmtDayKey(key);
  $('#day-sub').textContent = list.length
    ? `${list.length} drink${list.length === 1 ? '' : 's'} · ${fmtStd(std)} standard drinks. Day runs 4:00 am to 4:00 am.`
    : 'Drink-free. Day runs 4:00 am to 4:00 am.';
  $('#day-list').replaceChildren(...list.map((d) => entryRow(d)));
}

// ---------- Curve ----------
function renderCurve() {
  const ss = sessions();
  const now = Date.now();
  const wrap = $('#chart');
  const stats = $('#curve-stats');
  if (!ss.length) {
    $('#sess-label').textContent = 'No drinks yet';
    $('#sess-prev').disabled = true;
    $('#sess-next').disabled = true;
    stats.replaceChildren();
    wrap.replaceChildren(h('div', { class: 'chart-empty' }, 'Log a drink to see your estimated curve.'));
    return;
  }
  let idx = state.sessionIdx ?? ss.length - 1;
  idx = Math.max(0, Math.min(ss.length - 1, idx));
  // Skip sessions that start in the future (edited timestamps) when choosing the latest.
  if (state.sessionIdx == null) while (idx > 0 && ss[idx].start > now) idx--;
  state.sessionIdx = idx;
  const sess = ss[idx];
  const active = sess.start <= now && (sess.end === null || now < sess.end);

  $('#sess-label').textContent = active
    ? 'Now'
    : `${fmtDayKey(C.dayKey(sess.start), { weekday: 'short', month: 'short', day: 'numeric' })}, from ${fmtTime(sess.start)}`;
  $('#sess-prev').disabled = idx === 0;
  $('#sess-next').disabled = idx === ss.length - 1;

  const totalStd = C.standardDrinks(sess.drinks.reduce((a, d) => a + d.grams, 0));
  const stat = (label, value, note) =>
    h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), note ? h('div', { class: 'stat-note' }, note) : null);
  setKids(stats,
    active
      ? stat('Now', fmtBAC(C.bacAt(sess.sim, now)), 'est. g/dL')
      : stat('Drinks', fmtStd(totalStd), `std, ${sess.drinks.length} logged`),
    stat('Peak', fmtBAC(sess.peak), fmtTime(sess.peakTime)),
    stat('Back to 0.00', sess.end ? fmtTime(sess.end) : '—', zeroNote(sess, active)),
  );
  drawChart(wrap, sess, active ? now : null);
}

function zeroNote(sess, active) {
  if (!sess.end) return 'check settings';
  const nextDay = new Date(sess.end).toDateString() !== new Date(sess.start).toDateString();
  return `${active ? 'projected' : 'est.'}${nextDay ? ', next day' : ''}`;
}

function drawChart(wrap, sess, now) {
  wrap.replaceChildren();
  const W = Math.max(280, Math.round(wrap.clientWidth - 8 || 320));
  const H = 240;
  const m = { l: 42, r: 14, t: 22, b: 28 };
  const pts = sess.sim.points;
  const t0 = sess.start;
  const tEnd = sess.end ?? pts[pts.length - 1].t;
  const span = Math.max(tEnd - t0, 60 * MIN);
  const t1 = t0 + span * 1.04;

  const yStepFor = (max) => (max <= 0.12 ? 0.02 : max <= 0.3 ? 0.05 : 0.1);
  let yMax = Math.max(0.1, sess.peak * 1.15);
  const yStep = yStepFor(yMax);
  yMax = Math.ceil(yMax / yStep - 1e-9) * yStep;

  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * pw;
  const y = (b) => m.t + ph - (b / yMax) * ph;

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Estimated BAC curve, peak ${fmtBAC(sess.peak)} at ${fmtTime(sess.peakTime)}` });
  const grad = s('linearGradient', { id: 'bac-fill', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(s('stop', { class: 'fill-top', offset: '0%' }), s('stop', { class: 'fill-bottom', offset: '100%' }));
  const defs = s('defs');
  defs.append(grad);
  svg.append(defs);

  // Grid + y labels
  for (let v = 0; v <= yMax + 1e-9; v += yStep) {
    const yy = y(v);
    svg.append(s('line', { class: v === 0 ? 'base-line' : 'grid-line', x1: m.l, x2: W - m.r, y1: yy, y2: yy }));
    svg.append(s('text', { class: 'axis-text', x: m.l - 6, y: yy + 4, 'text-anchor': 'end' }, v === 0 ? '0' : v.toFixed(2).replace(/^0/, '')));
  }

  // X ticks on whole hours
  const spanH = (t1 - t0) / 3_600_000;
  const stepH = [1, 2, 3, 4, 6, 12, 24].find((n) => spanH / n <= 6) || 24;
  const tick = new Date(t0);
  tick.setMinutes(0, 0, 0);
  tick.setHours(tick.getHours() + 1);
  while (tick.getHours() % stepH !== 0) tick.setHours(tick.getHours() + 1);
  for (; tick.getTime() <= t1; tick.setHours(tick.getHours() + stepH)) {
    const xx = x(tick.getTime());
    svg.append(s('line', { class: 'grid-line', x1: xx, x2: xx, y1: m.t, y2: m.t + ph }));
    svg.append(s('text', { class: 'axis-text', x: xx, y: H - 8, 'text-anchor': 'middle' },
      tick.toLocaleTimeString([], { hour: 'numeric' }).replace(/\s?([AP])M/i, (_, a) => a.toLowerCase() + 'm')));
  }

  // 0.08 reference line
  const yRef = y(0.08);
  svg.append(s('line', { class: 'ref-line', x1: m.l, x2: W - m.r, y1: yRef, y2: yRef }));
  svg.append(s('text', { class: 'ref-text', x: W - m.r - 2, y: yRef - 5, 'text-anchor': 'end' }, '0.08'));

  // Curve: downsample to about one point per pixel
  const every = Math.max(1, Math.floor(pts.length / pw));
  const sample = pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
  const pathFor = (list) => list.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.bac).toFixed(1)}`).join('');
  const areaFor = (list) => list.length < 2 ? '' :
    `${pathFor(list)}L${x(list[list.length - 1].t).toFixed(1)},${y(0)}L${x(list[0].t).toFixed(1)},${y(0)}Z`;

  if (now != null) {
    const nowPt = { t: now, bac: C.bacAt(sess.sim, now) };
    const past = [...sample.filter((p) => p.t < now), nowPt];
    const future = [nowPt, ...sample.filter((p) => p.t > now)];
    svg.append(s('path', { class: 'curve-area', d: areaFor(past) }));
    svg.append(s('path', { class: 'curve-area future', d: areaFor(future) }));
    svg.append(s('path', { class: 'curve-line', d: pathFor(past) }));
    svg.append(s('path', { class: 'curve-line future', d: pathFor(future) }));
    const nx = x(now);
    svg.append(s('line', { class: 'now-line', x1: nx, x2: nx, y1: m.t - 4, y2: m.t + ph }));
    svg.append(s('text', { class: 'now-text', x: nx, y: m.t - 8, 'text-anchor': nx > W - 40 ? 'end' : 'middle' }, 'Now'));
    svg.append(s('circle', { class: 'cross-dot', cx: nx, cy: y(nowPt.bac), r: 5 }));
  } else {
    svg.append(s('path', { class: 'curve-area', d: areaFor(sample) }));
    svg.append(s('path', { class: 'curve-line', d: pathFor(sample) }));
  }

  // Drink markers on the baseline
  for (const d of sess.drinks) svg.append(s('circle', { class: 'drink-dot', cx: x(timeOf(d)), cy: y(0), r: 4.5 }));

  // Crosshair + tooltip
  const cross = s('g', { visibility: 'hidden' });
  const cl = s('line', { class: 'cross-line', y1: m.t, y2: m.t + ph });
  const cd = s('circle', { class: 'cross-dot', r: 5 });
  cross.append(cl, cd);
  svg.append(cross);
  const hit = s('rect', { x: m.l, y: 0, width: pw, height: H, fill: 'transparent' });
  svg.append(hit);
  const tip = h('div', { class: 'tooltip', hidden: true });
  wrap.append(svg, tip);

  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let t = t0 + ((px - m.l) / pw) * (t1 - t0);
    t = Math.max(t0, Math.min(tEnd, Math.round((t - t0) / MIN) * MIN + t0));
    const b = C.bacAt(sess.sim, t);
    const xx = x(t);
    cl.setAttribute('x1', xx); cl.setAttribute('x2', xx);
    cd.setAttribute('cx', xx); cd.setAttribute('cy', y(b));
    cross.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('strong', null, fmtBAC(b)), `${fmtTime(t)}${now != null && t > now ? ' · projected' : ''}`);
    tip.hidden = false;
    const left = (xx / W) * r.width + 4;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.max(half + 4, Math.min(r.width - half + 4, left))}px`;
  };
  const leave = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', leave);
  hit.addEventListener('pointercancel', leave);
}

// ---------- Calendar ----------
function trackingStart() {
  let start = state.settings.tracking_start;
  if (state.drinks.length) {
    const first = C.dayKey(timeOf(state.drinks[0]));
    if (!start || first < start) start = first;
  }
  return start || C.dayKey(Date.now());
}

function renderCalendar() {
  const { y, m } = state.calMonth;
  const todayKey = C.dayKey(Date.now());
  const { y: ty, m: tm } = C.parseKey(todayKey);
  const start = trackingStart();
  const map = totals();

  $('#cal-title').textContent = new Date(y, m - 1, 1).toLocaleDateString([], { month: 'long', year: 'numeric' });
  $('#cal-next').disabled = y > ty || (y === ty && m >= tm);

  const grid = $('#cal-grid');
  const cells = [];
  const firstDow = new Date(y, m - 1, 1).getDay();
  for (let i = 0; i < firstDow; i++) cells.push(h('div', { class: 'cal-blank' }));
  const daysInMonth = new Date(y, m, 0).getDate();
  let free = 0, drinking = 0, tracked = 0, stdSum = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const key = C.ymd(new Date(y, m - 1, d, 12));
    const tot = map.get(key);
    const std = tot ? tot.std : 0;
    let cls = 'cal-day';
    let val = '';
    let label = fmtDayKey(key, { weekday: 'long', month: 'long', day: 'numeric' });
    let disabled = false;
    if (key > todayKey) {
      cls += ' future';
      disabled = true;
    } else if (tot && tot.count) {
      const lvl = C.drinkLevel(std);
      cls += ` lvl${lvl}`;
      val = fmtStd(std);
      label += `: ${fmtStd(std)} standard drinks`;
      drinking++; tracked++; stdSum += std;
    } else if (key >= start) {
      cls += ' free';
      val = '✓';
      label += ': drink-free';
      free++; tracked++;
    } else {
      cls += ' untracked';
      label += ': not tracked';
    }
    if (key === todayKey) { cls += ' today'; label += ' (today)'; }
    cells.push(h('button', { type: 'button', class: cls, 'aria-label': label, disabled, onclick: () => openDay(key) },
      h('span', { class: 'num' }, d), h('span', { class: 'val', 'aria-hidden': 'true' }, val)));
  }
  grid.replaceChildren(...cells);

  const sw = (cls, title) => h('span', { class: `sw ${cls}`, title });
  $('#cal-legend').replaceChildren(
    h('span', null, h('span', { class: 'sw', style: 'background:var(--free)' }), 'Drink-free'),
    h('span', null,
      h('span', { class: 'scale' }, [1, 2, 3, 4, 5].map((n) => h('span', { class: 'sw', style: `background:var(--lvl${n})` }))),
      ' ≤1, ≤2, ≤4, ≤6, 6+ std drinks'),
  );

  const stat = (label, value, note) =>
    h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), h('div', { class: 'stat-note' }, note));
  $('#cal-summary').replaceChildren(
    stat('Drink-free', String(free), `of ${tracked} day${tracked === 1 ? '' : 's'}`),
    stat('Total', fmtStd(stdSum), 'std drinks'),
    stat('Average', drinking ? fmtStd(stdSum / drinking) : '—', 'std per drinking day'),
  );
}

function shiftMonth(delta) {
  let { y, m } = state.calMonth;
  m += delta;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  state.calMonth = { y, m };
  renderCalendar();
}

// ---------- Profile form (onboarding + settings) ----------
function segmented(options, current, onPick, label) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label },
    options.map(([value, text]) =>
      h('button', { type: 'button', 'aria-pressed': String(current === value), onclick: () => onPick(value) }, text)));
}

function profileForm(initial, onValid) {
  const p = { age: NaN, sex: '', weight_kg: NaN, height_cm: NaN, units: 'us', ...(initial || {}) };
  const root = h('div', { class: 'profile-form' });
  let inp = {};

  const readInputs = () => {
    if (!inp.age) return;
    p.age = num(inp.age.value);
    const w = num(inp.weight.value);
    p.weight_kg = p.units === 'metric' ? w : C.lbToKg(w);
    if (p.units === 'metric') p.height_cm = num(inp.cm.value);
    else {
      const ft = num(inp.ft.value);
      const inches = num(inp.inch.value);
      p.height_cm = Number.isFinite(ft) ? C.ftInToCm(ft, Number.isFinite(inches) ? inches : 0) : NaN;
    }
  };

  const errors = () => {
    const e = [];
    if (!(p.age >= 15 && p.age <= 120)) e.push(['age', 'Enter your age.']);
    if (p.sex !== 'male' && p.sex !== 'female') e.push(['sex', 'Choose male or female.']);
    if (!(p.weight_kg >= 25 && p.weight_kg <= 350)) e.push(['weight', 'Enter your weight.']);
    if (!(p.height_cm >= 100 && p.height_cm <= 250)) e.push(['height', 'Enter your height.']);
    return e;
  };

  const profile = () => ({
    age: Math.round(p.age),
    sex: p.sex,
    weight_kg: round(p.weight_kg, 2),
    height_cm: round(p.height_cm, 1),
    units: p.units,
  });

  const updateTbw = () => {
    const out = $('.tbw', root);
    if (!out) return;
    const tbw = errors().length ? NaN : C.totalBodyWater(profile());
    out.textContent = Number.isFinite(tbw) && tbw > 0
      ? `Estimated body water: ${round(tbw, 1)} L. One standard drink adds about ${fmtBAC(C.peakContribution(14, tbw))} at peak, before elimination.`
      : '';
  };

  const emit = () => {
    readInputs();
    updateTbw();
    if (!errors().length && onValid) onValid(profile());
  };

  const numInput = (value, attrs) =>
    h('input', { type: 'number', inputmode: 'decimal', step: 'any', value: Number.isFinite(value) ? String(value) : '', onchange: emit, ...attrs });

  const draw = () => {
    const metric = p.units === 'metric';
    const ftin = Number.isFinite(p.height_cm) ? C.cmToFtIn(p.height_cm) : { ft: NaN, in: NaN };
    inp = {
      age: numInput(p.age, { min: '15', max: '120', 'aria-label': 'Age in years', inputmode: 'numeric' }),
      weight: numInput(Number.isFinite(p.weight_kg) ? round(metric ? p.weight_kg : C.kgToLb(p.weight_kg), metric ? 1 : 0) : NaN,
        { min: '0', 'aria-label': metric ? 'Weight in kilograms' : 'Weight in pounds' }),
    };
    if (metric) inp.cm = numInput(Number.isFinite(p.height_cm) ? Math.round(p.height_cm) : NaN, { min: '0', 'aria-label': 'Height in centimeters' });
    else {
      inp.ft = numInput(ftin.ft, { min: '0', max: '8', 'aria-label': 'Height, feet', inputmode: 'numeric' });
      inp.inch = numInput(ftin.in, { min: '0', max: '11', 'aria-label': 'Height, inches', inputmode: 'numeric' });
    }
    setKids(root,
      h('div', { class: 'field' }, h('span', null, 'Units'),
        segmented([['us', 'lb · ft · oz'], ['metric', 'kg · cm · mL']], p.units, (v) => {
          readInputs(); p.units = v; draw(); emit();
        }, 'Units')),
      h('label', { class: 'field' }, h('span', null, 'Age (years)'), inp.age),
      h('div', { class: 'field' }, h('span', null, 'Sex (used only for the body-water formula)'),
        segmented([['male', 'Male'], ['female', 'Female']], p.sex, (v) => { readInputs(); p.sex = v; draw(); emit(); }, 'Sex')),
      h('label', { class: 'field' }, h('span', null, metric ? 'Weight (kg)' : 'Weight (lb)'), inp.weight),
      metric
        ? h('label', { class: 'field' }, h('span', null, 'Height (cm)'), inp.cm)
        : h('div', { class: 'field' }, h('span', null, 'Height'),
            h('div', { class: 'inline-inputs' }, inp.ft, h('span', { class: 'suffix' }, 'ft'), inp.inch, h('span', { class: 'suffix' }, 'in'))),
      h('p', { class: 'hint tbw' }),
    );
    updateTbw();
  };
  draw();

  return {
    el: root,
    read() {
      readInputs();
      return { profile: profile(), errors: errors().map((e) => e[1]) };
    },
  };
}

// ---------- Onboarding ----------
function startOnboarding() {
  const form = profileForm({ units: 'us' });
  $('#ob-profile').replaceChildren(form.el);
  renderInstallHint($('#ob-install'), true);
  $('#ob-form').onsubmit = async (e) => {
    e.preventDefault();
    const { profile, errors } = form.read();
    if (errors.length) {
      $('#ob-error').textContent = errors.join(' ');
      $('#ob-error').hidden = false;
      return;
    }
    state.profile = profile;
    store.saveProfile(profile);
    if (!state.settings.tracking_start) {
      state.settings.tracking_start = C.dayKey(Date.now());
      store.saveSettings(state.settings);
    }
    try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
    changed();
    showView('log');
  };
  showView('onboarding');
}

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const isAndroid = () => /android/i.test(navigator.userAgent);
// Which browser to give "Add to Home Screen" steps for.
function browserKind() {
  const ua = navigator.userAgent;
  if (isIOS()) {
    if (/CriOS/i.test(ua)) return 'ios-chrome';
    if (/FxiOS|EdgiOS|OPiOS|GSA\//i.test(ua)) return 'ios-other';
    return 'ios-safari';
  }
  if (isAndroid()) {
    return /Chrome\//i.test(ua) && !/SamsungBrowser|EdgA|OPR|Firefox|YaBrowser|wv\)/i.test(ua) ? 'android-chrome' : 'android-other';
  }
  return 'desktop';
}

const INSTALL_STEPS = {
  'ios-safari': 'In Safari, tap Share (the square with the arrow), then “Add to Home Screen”, and open Drink Log from the new icon.',
  'ios-chrome': 'In Chrome, tap Share (in the address bar, or ⋯ then Share), then “Add to Home Screen”, and open Drink Log from the new icon. '
    + 'If you don’t see it, open this page in Safari instead.',
  'ios-other': 'Tap your browser’s Share button, then “Add to Home Screen”, and open Drink Log from the new icon. '
    + 'If you don’t see it, open this page in Safari.',
  'android-chrome': 'In Chrome, tap ⋮ (top right), then “Add to Home screen” and choose Install (on some phones it says “Install app”). '
    + 'Open Drink Log from the new icon.',
  'android-other': 'Open your browser’s menu and choose “Add to Home screen” or “Install”. If you don’t see it, open this page in Chrome.',
};

function renderInstallHint(box, onboarding) {
  if (!box) return;
  box.replaceChildren();
  if (isStandalone()) { box.hidden = true; return; }
  const kind = browserKind();
  const installBtn = state.installPrompt ? h('button', { type: 'button', class: 'btn primary block', onclick: async () => {
    const p = state.installPrompt;
    state.installPrompt = null;
    p.prompt();
    await p.userChoice.catch(() => {});
    renderInstallHint(box, onboarding);
  } }, 'Install app') : null;
  if (kind === 'desktop') {
    if (!installBtn) { box.hidden = true; return; }
    box.append('Install Drink Log as an app on this computer.', onboarding ? homeIconPicker({ compact: true }) : null, installBtn);
    box.hidden = false;
    return;
  }
  box.append(h('strong', null, 'Add to Home Screen first. '), INSTALL_STEPS[kind], ' ');
  if (onboarding && kind.startsWith('ios')) box.append('On iPhone the home-screen app keeps its own data, separate from this browser tab.');
  if (onboarding) box.append(homeIconPicker({ compact: true }));
  if (installBtn) box.append(installBtn);
  box.hidden = false;
}

// ---------- Appearance ----------
const ACCENT_INFO = {
  blue: { label: 'Blue', swatch: 'linear-gradient(180deg, #3384e3, #1c62bb)' },
  violet: { label: 'Violet', swatch: 'linear-gradient(180deg, #7b5ef0, #5a3dcf)' },
  rose: { label: 'Rose', swatch: 'linear-gradient(180deg, #e2477f, #c22a5f)' },
};
const FONT_INFO = {
  modern: { label: 'Modern', family: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif' },
  rounded: { label: 'Rounded', family: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif' },
  classic: { label: 'Classic', family: 'ui-serif, "New York", "Iowan Old Style", Georgia, "Noto Serif", serif' },
};

const HOME_GLYPH_INFO = {
  glass: 'Glass', beer: 'Beer mug', wine: 'Wine', cocktail: 'Martini', punch: 'Punch',
};
const HOME_STYLE_INFO = {
  gradient: { label: 'Gradient', sample: (c) => ACCENT_INFO[c].swatch },
  graphite: { label: 'Graphite', sample: () => 'linear-gradient(180deg, #29313d, #12161c)' },
};

// "glass-blue-gradient" -> { glyph, color, style }; anything unknown falls back to the default.
function parseHomeIcon(id) {
  const [glyph, color, style] = String(id || '').split('-');
  if (HOME_GLYPHS.includes(glyph) && store.HOME_COLORS.includes(color) && store.HOME_STYLES.includes(style)) {
    return { glyph, color, style, id: `${glyph}-${color}-${style}` };
  }
  return parseHomeIcon(store.DEFAULT_HOME_ICON);
}
const homeIconSrc = (id) => (id === store.DEFAULT_HOME_ICON ? 'icons/apple-touch-icon.png' : `icons/home/${id}/apple-touch-icon.png`);

// Point the icon Safari saves at "Add to Home Screen", and the manifest Chrome installs from, at the chosen set.
function applyHomeIcon() {
  const { id } = parseHomeIcon(state.settings.appearance?.homeIcon);
  const apple = document.getElementById('apple-icon');
  const manifest = document.getElementById('manifest-link');
  if (apple) apple.setAttribute('href', homeIconSrc(id));
  if (manifest) manifest.setAttribute('href', id === store.DEFAULT_HOME_ICON ? 'manifest.json' : `icons/home/${id}/manifest.json`);
}

function applyAppearance() {
  const a = state.settings.appearance || store.defaultAppearance();
  const root = document.documentElement;
  if (a.accent && a.accent !== 'blue' && ACCENT_INFO[a.accent]) root.dataset.accent = a.accent;
  else delete root.dataset.accent;
  if (a.font && a.font !== 'modern' && FONT_INFO[a.font]) root.dataset.font = a.font;
  else delete root.dataset.font;
  applyHomeIcon();
}

function homeIconNote() {
  if (!isStandalone()) {
    return [h('strong', null, 'Choose carefully. '),
      'The icon is set when you add Drink Log to your Home Screen. Changing it later means removing the app and adding it again, '
      + 'which deletes your log unless you Export a backup first.'];
  }
  if (isIOS()) {
    return [h('strong', null, 'Back up before changing. '),
      'Changing the icon means removing Drink Log from your Home Screen, which deletes your log. '
      + 'First Export your data below. Then open the site in Safari or Chrome, pick an icon there, '
      + 'tap Share, then Add to Home Screen, and Import in the new app. Remove the old icon only after that.'];
  }
  return [h('strong', null, 'Back up before changing. '),
    'Changing the icon means uninstalling Drink Log, which can delete your log. '
    + 'First Export your data below. Then long-press the Drink Log icon and tap Uninstall. Open the site in Chrome, '
    + 'Import your backup if your log is missing, pick an icon, then tap ⋮, “Add to Home screen” and choose Install.'];
}

// Three small rows (glass, color, style) and one large live preview. Re-renders itself in place.
function homeIconPicker({ compact = false } = {}) {
  const root = h('div', { class: `home-icon-picker${compact ? ' compact' : ''}` });
  const draw = () => {
    const cur = parseHomeIcon(state.settings.appearance?.homeIcon);
    const pick = (key, value) => {
      const next = { ...cur, [key]: value };
      const st = state.settings;
      st.appearance = { ...store.defaultAppearance(), ...st.appearance, homeIcon: `${next.glyph}-${next.color}-${next.style}` };
      store.saveSettings(st);
      applyHomeIcon();
      draw();
    };
    const row = (label, cls, items) => h('div', { class: 'home-icon-row' },
      h('span', { class: 'home-icon-label' }, label),
      h('div', { class: `choice-grid ${cls}`, role: 'group', 'aria-label': `Home-screen icon ${label.toLowerCase()}` }, items));
    setKids(root,
      h('div', { class: 'home-icon-preview' },
        h('img', { src: homeIconSrc(cur.id), alt: `Home-screen icon: ${HOME_GLYPH_INFO[cur.glyph]}, ${ACCENT_INFO[cur.color].label}, ${HOME_STYLE_INFO[cur.style].label}`, width: '84', height: '84' }),
        h('span', { class: 'home-icon-caption' }, 'Drink Log')),
      h('div', { class: 'home-icon-rows' },
        row('Glass', 'glyphs', HOME_GLYPHS.map((g) => h('button', {
          type: 'button', class: 'choice mini', 'aria-pressed': String(cur.glyph === g), 'aria-label': HOME_GLYPH_INFO[g],
          title: HOME_GLYPH_INFO[g], 'data-home-glyph': g, onclick: () => pick('glyph', g),
        }, lineIcon(HOME_GLYPH_PATHS[g])))),
        row('Color', 'colors', store.HOME_COLORS.map((c) => h('button', {
          type: 'button', class: 'choice mini', 'aria-pressed': String(cur.color === c), 'aria-label': ACCENT_INFO[c].label,
          title: ACCENT_INFO[c].label, 'data-home-color': c, onclick: () => pick('color', c),
        }, h('span', { class: 'swatch', style: `background:${ACCENT_INFO[c].swatch}`, 'aria-hidden': 'true' })))),
        row('Style', 'styles', store.HOME_STYLES.map((k) => h('button', {
          type: 'button', class: 'choice mini wide', 'aria-pressed': String(cur.style === k), 'data-home-style': k,
          onclick: () => pick('style', k),
        }, h('span', { class: 'swatch square', style: `background:${HOME_STYLE_INFO[k].sample(cur.color)}`, 'aria-hidden': 'true' }),
        HOME_STYLE_INFO[k].label)))),
      h('p', { class: 'hint home-icon-note' }, homeIconNote()),
    );
  };
  draw();
  return root;
}

function appearanceSection() {
  const st = state.settings;
  const set = (key, value) => {
    st.appearance = { ...store.defaultAppearance(), ...st.appearance, [key]: value };
    store.saveSettings(st);
    applyAppearance();
    renderSettings();
    if (state.view === 'curve') renderCurve();
  };
  const a = st.appearance;
  return h('section', { class: 'settings-section' },
    h('h2', null, 'Appearance'),
    h('div', { class: 'field' }, h('span', null, 'Color'),
      h('div', { class: 'choice-grid', role: 'group', 'aria-label': 'Color' },
        store.ACCENTS.map((k) => h('button', {
          type: 'button', class: 'choice', 'aria-pressed': String(a.accent === k), onclick: () => set('accent', k),
        }, h('span', { class: 'swatch', style: `background:${ACCENT_INFO[k].swatch}`, 'aria-hidden': 'true' }), ACCENT_INFO[k].label)))),
    h('div', { class: 'field' }, h('span', null, 'Font'),
      h('div', { class: 'choice-grid', role: 'group', 'aria-label': 'Font' },
        store.FONTS.map((k) => h('button', {
          type: 'button', class: 'choice', 'aria-pressed': String(a.font === k), onclick: () => set('font', k),
        }, h('span', { class: 'sample', style: `font-family:${FONT_INFO[k].family}`, 'aria-hidden': 'true' }, 'Aa'), FONT_INFO[k].label)))),
    h('p', { class: 'hint' }, 'Light and dark mode follow your phone’s setting. Green always means a drink-free day.'),
    h('div', { class: 'field' }, h('span', null, 'Home-screen icon'), homeIconPicker()),
  );
}

// ---------- Settings ----------
function renderSettings() {
  const root = $('#settings-root');
  const st = state.settings;

  const saveSettings = () => { store.saveSettings(st); changed(); };

  // Profile
  const pf = profileForm(state.profile, (profile) => {
    const unitsChanged = profile.units !== state.profile.units;
    state.profile = profile;
    store.saveProfile(profile);
    changed();
    if (unitsChanged) renderPresetEditor();
  });

  // Model
  const modelInput = (key, attrs, label, hint) => {
    const i = h('input', {
      type: 'number', inputmode: 'decimal', step: 'any', value: String(st[key]), ...attrs,
      onchange: (e) => {
        const v = num(e.target.value);
        const ok = v >= Number(attrs.min) && v <= Number(attrs.max);
        e.target.setAttribute('aria-invalid', String(!ok));
        if (ok) { st[key] = v; saveSettings(); }
      },
    });
    return h('label', { class: 'field' }, h('span', null, label), i, h('span', { class: 'hint', style: 'display:block' }, hint));
  };

  // Default ABV
  const abvFields = h('div', { class: 'abv-grid' }, Object.entries(TYPES).filter(([type]) => type !== 'punch').map(([type, info]) =>
    h('label', { class: 'field' }, h('span', null, `${info.label} (%)`),
      h('input', {
        type: 'number', inputmode: 'decimal', step: 'any', min: '0', max: '100',
        value: st.default_abv[type] == null ? '' : String(st.default_abv[type]),
        placeholder: type === 'other' ? 'Ask each time' : '',
        onchange: (e) => {
          const raw = e.target.value.trim();
          const v = num(raw);
          if (raw === '' && type === 'other') { st.default_abv[type] = null; saveSettings(); return; }
          const ok = v > 0 && v <= 100;
          e.target.setAttribute('aria-invalid', String(!ok));
          if (ok) { st.default_abv[type] = v; saveSettings(); }
        },
      }))));

  const presetBox = h('div', { id: 'preset-editor' });

  const persistNote = h('p', { class: 'hint', id: 'persist-note' });
  const installBox = h('div', { class: 'note', hidden: true });
  const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importData(e.target) });

  setKids(root,
    h('section', { class: 'settings-section' }, h('h2', null, 'Profile'), pf.el),
    appearanceSection(),
    h('section', { class: 'settings-section' },
      h('h2', null, 'Estimate'),
      modelInput('absorption_min', { min: '0', max: '180' }, 'Absorption time (minutes)', 'Each drink is absorbed evenly over this time. Default 30.'),
      modelInput('elimination_per_hr', { min: '0.005', max: '0.04' }, 'Elimination rate (g/dL per hour)', 'Typical range 0.010 to 0.020. Default 0.015.'),
      h('button', { type: 'button', class: 'link-btn', onclick: () => {
        st.absorption_min = C.DEFAULT_ABSORPTION_MIN; st.elimination_per_hr = C.DEFAULT_ELIMINATION_PER_HR; saveSettings(); renderSettings();
      } }, 'Reset to defaults')),
    h('section', { class: 'settings-section' }, h('h2', null, 'Default ABV'), h('p', { class: 'hint' }, 'You can still change ABV for any single drink as you log it.'), abvFields),
    h('section', { class: 'settings-section' }, h('h2', null, 'Amount presets'), presetBox),
    h('section', { class: 'settings-section' },
      h('h2', null, 'Your data'),
      h('p', { class: 'hint' }, `${state.drinks.length} drink${state.drinks.length === 1 ? '' : 's'} stored on this device only.`),
      persistNote,
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn secondary', onclick: exportData }, 'Export JSON'),
        h('button', { type: 'button', class: 'btn secondary', onclick: () => fileInput.click() }, 'Import JSON'),
        fileInput),
      h('button', { type: 'button', class: 'btn danger block', onclick: deleteAll }, 'Delete all data'),
      installBox),
    h('section', { class: 'settings-section' },
      h('h2', null, 'About'),
      h('p', { class: 'safety' }, SAFETY_TEXT),
      h('p', { class: 'hint' }, `Drink Log ${APP_VERSION}. Standard drink = 14 g alcohol (US). Body water uses the Watson formula.`)),
  );
  renderPresetEditor();
  renderInstallHint(installBox, false);
  updatePersistNote();
}

async function updatePersistNote() {
  const el = $('#persist-note');
  if (!el || !navigator.storage?.persisted) return;
  const persisted = await navigator.storage.persisted().catch(() => false);
  el.replaceChildren(persisted
    ? 'Storage is marked persistent.'
    : 'The browser may clear this data if the device runs low on space. Export a backup now and then.');
  if (!persisted && navigator.storage.persist) {
    el.append(' ', h('button', { type: 'button', class: 'link-btn', onclick: async () => {
      await navigator.storage.persist().catch(() => false);
      updatePersistNote();
    } }, 'Ask to keep data'));
  }
}

function renderPresetEditor() {
  const box = $('#preset-editor');
  if (!box) return;
  const st = state.settings;
  const save = () => { store.saveSettings(st); changed(); };

  const groups = Object.entries(TYPES).map(([type, info]) => {
    const rows = presetsFor(type).map((p) =>
      h('div', { class: 'preset-row' },
        h('input', {
          type: 'text', value: p.label || '', placeholder: 'Label (optional)', 'aria-label': `${info.label} preset label`, maxlength: '24',
          onchange: (e) => { p.label = e.target.value.trim(); save(); },
        }),
        h('div', { class: 'inline-inputs' },
          h('input', {
            type: 'number', inputmode: 'decimal', step: 'any', min: '0', value: String(volToUser(p.volume_mL)), 'aria-label': `${info.label} preset amount in ${volUnit()}`,
            onchange: (e) => {
              const v = num(e.target.value);
              const ok = v > 0;
              e.target.setAttribute('aria-invalid', String(!ok));
              if (ok) { p.volume_mL = round(userToMl(v), 2); save(); }
            },
          }),
          h('span', { class: 'suffix' }, volUnit())),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove ${p.label || fmtVol(p.volume_mL)} ${info.label} preset`, onclick: () => {
          st.presets = st.presets.filter((x) => x !== p); save(); renderPresetEditor();
        } }, '×')));
    return h('div', { class: 'preset-type' },
      h('h3', null, info.label),
      rows,
      h('button', { type: 'button', class: 'link-btn', onclick: () => {
        const last = presetsFor(type).slice(-1)[0];
        st.presets.push({ id: uuid(), type, label: '', volume_mL: last ? last.volume_mL : C.ozToMl(type === 'beer' ? 12 : 5) });
        save(); renderPresetEditor();
      } }, `+ Add ${info.label.toLowerCase()} preset`));
  });
  box.replaceChildren(...groups,
    h('button', { type: 'button', class: 'link-btn', onclick: () => {
      if (!confirm('Reset all presets to the defaults?')) return;
      st.presets = store.defaultPresets(); save(); renderPresetEditor();
    } }, 'Reset presets to defaults'));
}

// ---------- Export / import / delete ----------
function exportPayload() {
  return {
    app: 'drink-log',
    format_version: 1,
    exported_at: new Date().toISOString(),
    profile: state.profile,
    settings: state.settings,
    drinks: state.drinks,
  };
}

async function exportData() {
  const json = JSON.stringify(exportPayload(), null, 2);
  const name = `drink-log-${C.ymd(new Date())}.json`;
  const file = new File([json], name, { type: 'application/json' });
  // On phones the share sheet is the reliable way to save a file from an installed app.
  if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  showToast('Exported ' + name);
}

function validDrink(d) {
  return d && typeof d.id === 'string' && Number.isFinite(Date.parse(d.timestamp)) &&
    C.DRINK_TYPES.includes(d.type) && d.volume_mL > 0 && d.abv > 0 && d.abv <= 100;
}

async function importData(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    alert('That file is not valid JSON.');
    return;
  }
  if (!data || data.app !== 'drink-log' || !Array.isArray(data.drinks)) {
    alert('That file is not a Drink Log export.');
    return;
  }
  const drinks = data.drinks.filter(validDrink).map((d) => ({
    ...d,
    grams: Number.isFinite(d.grams) ? d.grams : round(C.alcoholGrams(d.volume_mL, d.abv), 3),
  }));
  const skipped = data.drinks.length - drinks.length;
  const msg = `Replace everything on this device with ${drinks.length} drink${drinks.length === 1 ? '' : 's'} from this file` +
    `${data.profile ? ', plus the profile and settings' : ''}?${skipped ? ` ${skipped} invalid entries will be skipped.` : ''}`;
  if (!confirm(msg)) return;

  await db.replaceAll(drinks);
  state.drinks = drinks;
  sortDrinks();
  if (data.profile && data.profile.weight_kg > 0 && data.profile.height_cm > 0) {
    state.profile = { units: 'us', ...data.profile };
    store.saveProfile(state.profile);
  }
  if (data.settings) {
    store.saveSettings(data.settings);
    state.settings = store.loadSettings();
    applyAppearance();
  }
  changed();
  if (!state.profile) {
    alert(`Imported ${drinks.length} drinks. The file had no profile, so please enter yours.`);
    startOnboarding();
    return;
  }
  if (state.view === 'onboarding') showView('log');
  else renderSettings();
  showToast(`Imported ${drinks.length} drinks`);
}

async function deleteAll() {
  if (!confirm('Delete all drinks, your profile and settings from this device? This cannot be undone. Export first if you want a backup.')) return;
  await db.clear();
  store.clearAll();
  state.drinks = [];
  state.profile = null;
  state.settings = store.loadSettings();
  applyAppearance();
  state.rev++;
  hideToast();
  startOnboarding();
}

// ---------- Wiring ----------
function wire() {
  for (const el of document.querySelectorAll('[data-safety]')) el.textContent = SAFETY_TEXT;
  for (const btn of document.querySelectorAll('.type-btn[data-type]')) $('.type-icon', btn).replaceChildren(drinkIcon(btn.dataset.type));

  $('#tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b) showView(b.dataset.view);
  });
  $('#type-grid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-type]');
    if (b) openSheet(b.dataset.type);
  });
  $('#bac-stat').addEventListener('click', () => showView('curve'));
  $('#ob-import').addEventListener('click', () => $('#ob-file').click());
  $('#ob-file').addEventListener('change', (e) => importData(e.target));

  $('#toast-undo').addEventListener('click', () => {
    const fn = toastUndo;
    hideToast();
    fn?.();
  });

  // Close dialogs on backdrop tap and on their × buttons.
  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    for (const b of dlg.querySelectorAll('[data-close]')) b.addEventListener('click', () => dlg.close());
  }

  $('#edit-form').addEventListener('submit', submitEdit);
  $('#edit-delete').addEventListener('click', deleteEditing);
  $('#edit-volume').addEventListener('input', updateEditStd);
  $('#edit-abv').addEventListener('input', updateEditStd);
  $('#edit-type').addEventListener('change', (e) => {
    if (state.editing) return;
    const abv = state.settings.default_abv[e.target.value];
    $('#edit-abv').value = abv ?? '';
    const p = presetsFor(e.target.value)[0];
    if (p) $('#edit-volume').value = volToUser(p.volume_mL);
    updateEditStd();
  });

  $('#day-add').addEventListener('click', () => {
    const key = state.dayKey;
    const now = Date.now();
    const time = key === C.dayKey(now) ? now : C.dayBounds(key).start + 16 * 3_600_000; // 8 pm
    openEdit(null, { time });
  });

  $('#sess-prev').addEventListener('click', () => { state.sessionIdx = Math.max(0, state.sessionIdx - 1); renderCurve(); });
  $('#sess-next').addEventListener('click', () => { state.sessionIdx += 1; renderCurve(); });
  $('#cal-prev').addEventListener('click', () => shiftMonth(-1));
  $('#cal-next').addEventListener('click', () => shiftMonth(1));

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.view === 'curve') renderCurve(); }, 150);
  });

  // Keep "now" fresh: every 30 s, and whenever the app comes back to the foreground.
  setInterval(() => { if (document.visibilityState === 'visible') renderAll(); }, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const { y, m } = C.parseKey(C.dayKey(Date.now()));
      if (state.view !== 'calendar') state.calMonth = { y, m };
      renderAll();
    }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.view === 'onboarding') renderInstallHint($('#ob-install'), true);
    if (state.view === 'settings') renderSettings();
  });
}

// Updates: check for a new version on open and whenever the app comes back to the foreground
// (an iPhone home-screen app resumes instead of reloading). When the new version takes over,
// reload so it shows at once — unless a dialog is open or a field is being edited, then wait
// until the next time the app comes back to the foreground.
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  let reloading = false;
  let pending = false;
  const busy = () => !!document.querySelector('dialog[open]')
    || !!document.activeElement?.matches?.('input, select, textarea');
  const reload = () => { if (!reloading) { reloading = true; location.reload(); } };
  sw.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install: this page is already current
    if (busy()) pending = true; else reload();
  });
  sw.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (pending) reload(); else check();
    });
    setInterval(check, 60 * 60 * 1000);
  }).catch((err) => console.warn('Service worker registration failed', err));
}

async function init() {
  state.settings = store.loadSettings();
  state.profile = store.loadProfile();
  try {
    state.drinks = await db.getAll();
  } catch (err) {
    console.error(err);
    state.drinks = [];
    setTimeout(() => showToast('Could not open storage on this device.'), 0);
  }
  sortDrinks();
  applyAppearance();
  const { y, m } = C.parseKey(C.dayKey(Date.now()));
  state.calMonth = { y, m };
  wire();
  if (state.profile) showView('log');
  else startOnboarding();
  registerServiceWorker();
}

init();
