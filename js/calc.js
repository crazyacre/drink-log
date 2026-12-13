// Pure calculation module: no DOM, no storage. Safe to import from Node tests.

export const ETHANOL_DENSITY = 0.789; // g/mL
export const GRAMS_PER_US_STANDARD_DRINK = 14;
export const ML_PER_US_FL_OZ = 29.5735;
export const KG_PER_LB = 0.45359237;
export const CM_PER_IN = 2.54;
export const ML_PER_US_CUP = 236.5882;
export const BLOOD_WATER_FRACTION = 0.806;

export const DEFAULT_ABSORPTION_MIN = 30;
export const DEFAULT_ELIMINATION_PER_HR = 0.015; // g/dL per hour
export const DAY_START_HOUR = 4; // calendar day runs 4:00 am to 4:00 am
export const DRINK_TYPES = ['beer', 'wine', 'spirits', 'cocktail', 'other', 'punch'];

const MINUTE = 60_000;
const HOUR = 3_600_000;

// ---------- Units ----------
export const ozToMl = (oz) => oz * ML_PER_US_FL_OZ;
export const mlToOz = (mL) => mL / ML_PER_US_FL_OZ;
export const lbToKg = (lb) => lb * KG_PER_LB;
export const kgToLb = (kg) => kg / KG_PER_LB;
export const ftInToCm = (ft, inches) => ((ft || 0) * 12 + (inches || 0)) * CM_PER_IN;
export function cmToFtIn(cm) {
  let totalIn = Math.round(cm / CM_PER_IN);
  return { ft: Math.floor(totalIn / 12), in: totalIn % 12 };
}

// ---------- Alcohol per drink ----------
export function alcoholGrams(volume_mL, abv) {
  return volume_mL * (abv / 100) * ETHANOL_DENSITY;
}

export function standardDrinks(grams) {
  return grams / GRAMS_PER_US_STANDARD_DRINK;
}

// ---------- Mixed batches (punch) ----------
export const proofToAbv = (proof) => proof / 2; // US proof
export const abvToProof = (abv) => abv * 2;

/**
 * Strength of a mixed batch. ingredients: [{ volume_mL, abv }], mixers at abv 0.
 * Volumes are treated as additive (the small contraction when ethanol and water
 * mix is ignored, which slightly understates strength — the safer direction).
 */
export function mixStrength(ingredients) {
  let total_mL = 0;
  let alcohol_mL = 0;
  for (const i of ingredients || []) {
    if (!(i.volume_mL > 0)) continue;
    total_mL += i.volume_mL;
    alcohol_mL += i.volume_mL * (Math.max(0, i.abv || 0) / 100);
  }
  const abv = total_mL > 0 ? (alcohol_mL / total_mL) * 100 : 0;
  const grams = alcohol_mL * ETHANOL_DENSITY;
  return { total_mL, alcohol_mL, abv, grams, std: standardDrinks(grams) };
}

// ---------- Total body water (Watson), liters ----------
export function totalBodyWater({ sex, age, height_cm, weight_kg } = {}) {
  const ok = [height_cm, weight_kg].every((n) => Number.isFinite(n) && n > 0);
  if (!ok) return NaN;
  if (sex === 'male') {
    if (!(Number.isFinite(age) && age > 0)) return NaN;
    return 2.447 - 0.09516 * age + 0.1074 * height_cm + 0.3362 * weight_kg;
  }
  if (sex === 'female') {
    return -2.097 + 0.1069 * height_cm + 0.2466 * weight_kg;
  }
  return NaN;
}

// Peak contribution of one drink to BAC in g/dL, before any elimination.
export function peakContribution(grams, tbw) {
  return (grams * BLOOD_WATER_FRACTION) / (tbw * 10);
}

// ---------- BAC simulation ----------
export function timeOf(d) {
  if (Number.isFinite(d.time)) return d.time;
  return Date.parse(d.timestamp);
}

/**
 * Step one minute at a time from the first drink. Each step: add the alcohol
 * absorbed during that minute (each drink absorbs linearly over
 * `absorption_min` from its timestamp), then subtract elimination if BAC is
 * above zero, flooring at zero.
 *
 * drinks: [{ time (ms) | timestamp (ISO), grams }]
 * Returns { start, step, points: [{t, bac}], peak, peakTime, zeroTime }.
 * zeroTime is the first step after all absorption is complete at which BAC is
 * back to 0, or null if not reached before `end` / `max_hours`.
 * With no `end`, the simulation stops at zeroTime.
 */
export function simulateBAC(drinks, opts = {}) {
  const {
    tbw,
    absorption_min = DEFAULT_ABSORPTION_MIN,
    elimination_per_hr = DEFAULT_ELIMINATION_PER_HR,
    step_min = 1,
    end,
    max_hours = 72,
  } = opts;
  const step = step_min * MINUTE;
  const empty = { start: null, step, points: [], peak: 0, peakTime: null, zeroTime: null };
  if (!(tbw > 0) || !drinks || drinks.length === 0) return empty;

  const list = drinks
    .map((d) => ({ time: timeOf(d), peak: peakContribution(d.grams, tbw) }))
    .filter((d) => Number.isFinite(d.time) && Number.isFinite(d.peak) && d.peak > 0)
    .sort((a, b) => a.time - b.time);
  if (list.length === 0) return empty;

  const absMs = Math.max(0, absorption_min) * MINUTE;
  const elimPerStep = (Math.max(0, elimination_per_hr) * step_min) / 60;
  const start = list[0].time;
  const lastAbsEnd = list.reduce((m, d) => Math.max(m, d.time + absMs), start);
  const untilZero = end === undefined;
  const hardEnd = untilZero ? lastAbsEnd + max_hours * HOUR : end;

  let bac = 0;
  let t = start;
  let peak = 0;
  let peakTime = start;
  let zeroTime = null;
  let first = 0;
  const points = [{ t, bac: 0 }];

  while (t < hardEnd) {
    const a = t;
    const b = t + step;
    while (first < list.length && list[first].time + absMs < a) first++;
    let absorbed = 0;
    for (let i = first; i < list.length; i++) {
      const d = list[i];
      if (d.time >= b) break;
      if (absMs === 0) {
        if (d.time >= a) absorbed += d.peak;
      } else {
        const overlap = Math.min(b, d.time + absMs) - Math.max(a, d.time);
        if (overlap > 0) absorbed += (d.peak * overlap) / absMs;
      }
    }
    bac += absorbed;
    if (bac > 0) bac = Math.max(0, bac - elimPerStep);
    t = b;
    points.push({ t, bac });
    if (bac > peak) {
      peak = bac;
      peakTime = t;
    }
    if (bac === 0 && t >= lastAbsEnd) {
      zeroTime = t; // all drinks absorbed and eliminated: nothing more can happen
      break;
    }
  }
  return { start, step, points, peak, peakTime, zeroTime };
}

// Estimated BAC at `time` from a simulation result (linear between steps).
export function bacAt(sim, time) {
  if (!sim || sim.start === null || time < sim.start) return 0;
  const { points, step } = sim;
  const pos = (time - sim.start) / step;
  const i = Math.floor(pos);
  if (i >= points.length - 1) {
    return sim.zeroTime !== null ? 0 : points[points.length - 1].bac;
  }
  const f = pos - i;
  return points[i].bac + (points[i + 1].bac - points[i].bac) * f;
}

/**
 * Split drinks into sessions. A session starts with a drink and lasts until
 * the estimated BAC is back to zero; a drink logged before that joins it.
 * Returns [{ drinks, start, end, peak, peakTime, sim }] oldest first.
 */
export function splitSessions(drinks, params) {
  const sorted = drinks
    .filter((d) => Number.isFinite(timeOf(d)))
    .slice()
    .sort((a, b) => timeOf(a) - timeOf(b));
  const sessions = [];
  let cur = null;
  for (const d of sorted) {
    const t = timeOf(d);
    if (cur && (cur.sim.zeroTime === null || t < cur.sim.zeroTime)) {
      cur.drinks.push(d);
      cur.sim = simulateBAC(cur.drinks, params);
    } else {
      cur = { drinks: [d] };
      cur.sim = simulateBAC(cur.drinks, params);
      if (cur.sim.start === null) {
        cur = null; // drink with no alcohol
        continue;
      }
      sessions.push(cur);
    }
  }
  return sessions.map((s) => ({
    drinks: s.drinks,
    start: s.sim.start,
    end: s.sim.zeroTime,
    peak: s.sim.peak,
    peakTime: s.sim.peakTime,
    sim: s.sim,
  }));
}

// The latest session that has started by `now`, and its state.
export function statusAt(sessions, now) {
  let s = null;
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessions[i].start <= now) {
      s = sessions[i];
      break;
    }
  }
  if (!s) return { session: null, bac: 0, active: false, zeroTime: null };
  const active = s.end === null || now < s.end;
  return { session: s, bac: active ? bacAt(s.sim, now) : 0, active, zeroTime: s.end };
}

// ---------- Calendar days (4 am to 4 am local) ----------
const pad = (n) => String(n).padStart(2, '0');

export function ymd(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return { y, m, d };
}

export function dayKey(time, startHour = DAY_START_HOUR) {
  const d = new Date(time);
  if (d.getHours() < startHour) d.setDate(d.getDate() - 1);
  return ymd(d);
}

export function dayBounds(key, startHour = DAY_START_HOUR) {
  const { y, m, d } = parseKey(key);
  return {
    start: new Date(y, m - 1, d, startHour).getTime(),
    end: new Date(y, m - 1, d + 1, startHour).getTime(),
  };
}

export function addDays(key, n) {
  const { y, m, d } = parseKey(key);
  return ymd(new Date(y, m - 1, d + n, 12));
}

export function dailyTotals(drinks, startHour = DAY_START_HOUR) {
  const map = new Map();
  for (const d of drinks) {
    const t = timeOf(d);
    if (!Number.isFinite(t)) continue;
    const key = dayKey(t, startHour);
    const cur = map.get(key) || { grams: 0, std: 0, count: 0 };
    cur.grams += d.grams;
    cur.count += 1;
    cur.std = standardDrinks(cur.grams);
    map.set(key, cur);
  }
  return map;
}

// Calendar shade for a day's standard drinks. 0 means drink-free.
export const LEVEL_LIMITS = [1, 2, 4, 6]; // upper bounds of levels 1..4; level 5 is above 6
export function drinkLevel(std) {
  if (!(std > 0)) return 0;
  for (let i = 0; i < LEVEL_LIMITS.length; i++) if (std <= LEVEL_LIMITS[i] + 1e-9) return i + 1;
  return LEVEL_LIMITS.length + 1;
}
