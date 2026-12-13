// Profile and settings in localStorage.
import { ozToMl, DEFAULT_ABSORPTION_MIN, DEFAULT_ELIMINATION_PER_HR } from './calc.js';

const PROFILE_KEY = 'drinklog.profile';
const SETTINGS_KEY = 'drinklog.settings';

const oz = (n) => Math.round(ozToMl(n) * 100) / 100;

export function defaultPresets() {
  return [
    { id: 'beer-12', type: 'beer', label: '', volume_mL: oz(12) },
    { id: 'beer-16', type: 'beer', label: '', volume_mL: oz(16) },
    { id: 'beer-22', type: 'beer', label: '', volume_mL: oz(22) },
    { id: 'wine-5', type: 'wine', label: '', volume_mL: oz(5) },
    { id: 'wine-8', type: 'wine', label: '', volume_mL: oz(8) },
    { id: 'wine-bottle-share', type: 'wine', label: 'Bottle share', volume_mL: oz(12.7) },
    { id: 'spirits-1', type: 'spirits', label: '', volume_mL: oz(1) },
    { id: 'spirits-1.5', type: 'spirits', label: '', volume_mL: oz(1.5) },
    { id: 'spirits-3', type: 'spirits', label: '', volume_mL: oz(3) },
    { id: 'cocktail-single', type: 'cocktail', label: 'Single', volume_mL: oz(1.5) },
    { id: 'cocktail-double', type: 'cocktail', label: 'Double', volume_mL: oz(3) },
  ];
}

export function defaultAbv() {
  return { beer: 5, wine: 12, spirits: 40, cocktail: 40, other: null };
}

export const ACCENTS = ['blue', 'violet', 'rose'];
export const FONTS = ['modern', 'rounded', 'classic'];
export function defaultAppearance() {
  return { accent: 'blue', font: 'modern' };
}

export function defaultSettings() {
  return {
    absorption_min: DEFAULT_ABSORPTION_MIN,
    elimination_per_hr: DEFAULT_ELIMINATION_PER_HR,
    presets: defaultPresets(),
    default_abv: defaultAbv(),
    tracking_start: null, // 'YYYY-MM-DD', first day shown as tracked on the calendar
    appearance: defaultAppearance(),
  };
}

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function loadProfile() {
  const p = read(PROFILE_KEY);
  if (!p || !(p.weight_kg > 0) || !(p.height_cm > 0) || !p.sex) return null;
  return { units: 'us', ...p };
}

export function saveProfile(profile) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

export function loadSettings() {
  const s = read(SETTINGS_KEY) || {};
  const d = defaultSettings();
  return {
    ...d,
    ...s,
    default_abv: { ...d.default_abv, ...(s.default_abv || {}) },
    appearance: { ...d.appearance, ...(s.appearance || {}) },
    presets: Array.isArray(s.presets) ? s.presets : d.presets,
  };
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function clearAll() {
  localStorage.removeItem(PROFILE_KEY);
  localStorage.removeItem(SETTINGS_KEY);
}
