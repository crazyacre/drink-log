// Run with: npm test   (or: node --test tests/)
process.env.TZ = 'America/New_York'; // day-boundary tests need a fixed zone with DST

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../js/calc.js';

const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ± ${tol}, got ${actual}`);

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 1, 0); // 8:00 pm Dec 11 in New York
const ref = { sex: 'male', age: 40, height_cm: 180, weight_kg: 80 };
const params = (extra = {}) => ({ tbw: C.totalBodyWater(ref), absorption_min: 30, elimination_per_hr: 0.015, ...extra });
const drinkAt = (minutes, grams = 14) => ({ time: T0 + minutes * MIN, grams });

test('grams and standard drinks', () => {
  near(C.alcoholGrams(355, 5), 14.005, 0.001, '355 mL at 5%');
  near(C.standardDrinks(C.alcoholGrams(C.ozToMl(12), 5)), 1.0, 0.01, '12 oz beer');
  near(C.standardDrinks(C.alcoholGrams(C.ozToMl(5), 12)), 1.0, 0.01, '5 oz wine');
  near(C.standardDrinks(C.alcoholGrams(C.ozToMl(1.5), 40)), 1.0, 0.01, '1.5 oz spirits');
  assert.equal(C.standardDrinks(28), 2);
});

test('unit conversions round-trip', () => {
  near(C.lbToKg(176.37), 80, 0.01);
  near(C.kgToLb(C.lbToKg(150)), 150, 1e-9);
  near(C.ftInToCm(5, 11), 180.34, 0.001);
  assert.deepEqual(C.cmToFtIn(180), { ft: 5, in: 11 });
  near(C.mlToOz(C.ozToMl(12)), 12, 1e-9);
});

test('Watson TBW sanity check: 80 kg, 180 cm, 40-year-old male ≈ 44.9 L', () => {
  near(C.totalBodyWater(ref), 44.9, 0.05);
});

test('Watson TBW female formula ignores age', () => {
  const f = { sex: 'female', age: 30, height_cm: 165, weight_kg: 60 };
  near(C.totalBodyWater(f), -2.097 + 0.1069 * 165 + 0.2466 * 60, 1e-9);
  assert.equal(C.totalBodyWater(f), C.totalBodyWater({ ...f, age: 70 }));
});

test('TBW is NaN for missing or invalid input', () => {
  assert.ok(Number.isNaN(C.totalBodyWater({})));
  assert.ok(Number.isNaN(C.totalBodyWater({ ...ref, sex: 'x' })));
  assert.ok(Number.isNaN(C.totalBodyWater({ ...ref, weight_kg: 0 })));
});

test('one 14 g drink peaks near 0.025 g/dL before elimination', () => {
  near(C.peakContribution(14, C.totalBodyWater(ref)), 0.025, 0.0005);
});

test('with zero elimination the curve reaches the full peak and holds', () => {
  const sim = C.simulateBAC([drinkAt(0)], { ...params({ elimination_per_hr: 0 }), end: T0 + 120 * MIN });
  near(sim.peak, C.peakContribution(14, C.totalBodyWater(ref)), 1e-9);
  assert.equal(sim.peakTime, T0 + 30 * MIN);
  assert.equal(sim.zeroTime, null);
});

test('single drink: linear absorption over 30 min, then 0.015/hr elimination', () => {
  const sim = C.simulateBAC([drinkAt(0)], params());
  const p = C.peakContribution(14, C.totalBodyWater(ref));
  // Peak at end of absorption, minus 30 minutes of elimination.
  assert.equal(sim.peakTime, T0 + 30 * MIN);
  near(sim.peak, p - 0.0075, 1e-6);
  // Halfway through absorption.
  near(C.bacAt(sim, T0 + 15 * MIN), p / 2 - 0.015 / 4, 1e-6);
  // Back to zero after p / 0.015 hours (≈100.5 min) of elimination.
  const expectedZero = T0 + Math.ceil((p / 0.015) * 60) * MIN;
  assert.ok(Math.abs(sim.zeroTime - expectedZero) <= MIN, `zero at ${(sim.zeroTime - T0) / MIN} min`);
  assert.equal(C.bacAt(sim, sim.zeroTime + 60 * MIN), 0);
  assert.equal(C.bacAt(sim, T0 - MIN), 0);
});

test('BAC never goes negative and steps are one minute', () => {
  const sim = C.simulateBAC([drinkAt(0, 2)], params());
  assert.ok(sim.points.every((pt) => pt.bac >= 0));
  for (let i = 1; i < sim.points.length; i++) assert.equal(sim.points[i].t - sim.points[i - 1].t, MIN);
});

test('elimination applies only while BAC is above zero', () => {
  // Two drinks far apart: the second must peak as high as the first did.
  const a = C.simulateBAC([drinkAt(0)], params());
  const b = C.simulateBAC([drinkAt(0), drinkAt(300)], { ...params(), end: T0 + 400 * MIN });
  const secondPeak = Math.max(...b.points.filter((pt) => pt.t > T0 + 300 * MIN).map((pt) => pt.bac));
  near(secondPeak, a.peak, 1e-9);
});

test('drinks stack', () => {
  const one = C.simulateBAC([drinkAt(0)], params());
  const two = C.simulateBAC([drinkAt(0), drinkAt(0)], params());
  near(two.peak, 2 * one.peak + 0.0075, 1e-6); // elimination is per person, not per drink
  assert.ok(two.zeroTime > one.zeroTime);
});

test('zero absorption time means instant absorption', () => {
  const sim = C.simulateBAC([drinkAt(0)], params({ absorption_min: 0 }));
  const p = C.peakContribution(14, C.totalBodyWater(ref));
  assert.equal(sim.peakTime, T0 + MIN);
  near(sim.peak, p - 0.015 / 60, 1e-9);
});

test('timestamps can be ISO strings', () => {
  const iso = [{ timestamp: new Date(T0).toISOString(), grams: 14 }];
  assert.deepEqual(C.simulateBAC(iso, params()), C.simulateBAC([drinkAt(0)], params()));
});

test('sessions split when BAC returns to zero', () => {
  const s = C.splitSessions([drinkAt(0), drinkAt(45), drinkAt(600), drinkAt(20)], params());
  assert.equal(s.length, 2);
  assert.equal(s[0].drinks.length, 3);
  assert.equal(s[0].start, T0);
  assert.equal(s[1].start, T0 + 600 * MIN);
  assert.ok(s[0].end < s[1].start);
});

test('statusAt reports current BAC and projected zero time', () => {
  const s = C.splitSessions([drinkAt(0), drinkAt(30)], params());
  const now = T0 + 40 * MIN;
  const st = C.statusAt(s, now);
  assert.equal(st.active, true);
  assert.ok(st.bac > 0.02 && st.bac < 0.05, `bac ${st.bac}`);
  assert.equal(st.zeroTime, s[0].end);
  const later = C.statusAt(s, s[0].end + MIN);
  assert.equal(later.active, false);
  assert.equal(later.bac, 0);
  assert.equal(C.statusAt([], now).session, null);
});

test('calendar day runs 4:00 am to 4:00 am local time', () => {
  const local = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
  assert.equal(C.dayKey(local(2026, 12, 12, 23, 30)), '2026-12-12');
  assert.equal(C.dayKey(local(2026, 12, 13, 3, 59)), '2026-12-12');
  assert.equal(C.dayKey(local(2026, 12, 13, 4, 0)), '2026-12-13');
  assert.equal(C.dayKey(local(2027, 1, 1, 1, 0)), '2026-12-31');
});

test('day boundary survives daylight saving changes', () => {
  // Spring forward: 2026-03-08 02:00 -> 03:00 in New York.
  assert.equal(C.dayKey(Date.parse('2026-03-08T07:30:00Z')), '2026-03-07'); // 03:30 EDT
  assert.equal(C.dayKey(Date.parse('2026-03-08T08:00:00Z')), '2026-03-08'); // 04:00 EDT
  // Fall back: 2026-11-01 01:30 happens twice.
  assert.equal(C.dayKey(Date.parse('2026-11-01T05:30:00Z')), '2026-10-31');
  assert.equal(C.dayKey(Date.parse('2026-11-01T06:30:00Z')), '2026-10-31');
  const b = C.dayBounds('2026-03-08');
  assert.equal(b.end - b.start, 24 * 3_600_000);
  const fall = C.dayBounds('2026-10-31');
  assert.equal(fall.end - fall.start, 25 * 3_600_000);
});

test('addDays crosses months and years', () => {
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.addDays('2026-03-01', -1), '2026-02-28');
});

test('daily totals and calendar levels', () => {
  const local = (y, mo, d, h) => new Date(y, mo - 1, d, h).getTime();
  const totals = C.dailyTotals([
    { time: local(2026, 12, 12, 20), grams: 14 },
    { time: local(2026, 12, 13, 1), grams: 28 },
    { time: local(2026, 12, 13, 19), grams: 14 },
  ]);
  assert.equal(totals.get('2026-12-12').count, 2);
  near(totals.get('2026-12-12').std, 3, 1e-9);
  near(totals.get('2026-12-13').std, 1, 1e-9);
  assert.deepEqual([0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 6.5].map(C.drinkLevel), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
});

test('punch: mixers dilute, strength is alcohol over total volume', () => {
  // One 750 mL bottle of vodka (40%) + 2.25 L juice = 3 L at 10%
  const m = C.mixStrength([{ volume_mL: 750, abv: 40 }, { volume_mL: 2250, abv: 0 }]);
  assert.equal(m.total_mL, 3000);
  near(m.abv, 10, 1e-9);
  near(m.grams, 300 * 0.789, 1e-9);
  near(m.std, 300 * 0.789 / 14, 1e-9);
});

test('punch: several spirits and wine combine by volume', () => {
  const m = C.mixStrength([
    { volume_mL: 750, abv: 40 },   // rum
    { volume_mL: 750, abv: 12 },   // sparkling wine
    { volume_mL: 1000, abv: 0 },   // juice
  ]);
  near(m.abv, (300 + 90) / 2500 * 100, 1e-9); // 15.6%
});

test('punch: proof is twice ABV; empty or zero-volume input is safe', () => {
  assert.equal(C.proofToAbv(151), 75.5);
  assert.equal(C.abvToProof(40), 80);
  assert.deepEqual(C.mixStrength([]), { total_mL: 0, alcohol_mL: 0, abv: 0, grams: 0, std: 0 });
  assert.equal(C.mixStrength([{ volume_mL: 0, abv: 40 }, { volume_mL: 500, abv: 0 }]).abv, 0);
});
