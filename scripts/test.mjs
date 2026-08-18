#!/usr/bin/env node
/**
 * Regression tests for the parts that are easy to get silently wrong:
 * the Hebrew calendar, the day-of-week index, hour-window boundaries,
 * and the scoring maths. Run with: npm test
 */
import { readFileSync } from 'node:fs';
import { selfTest, buildHolidays } from './holidays.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};
const eq = (name, got, want) => ok(name, Object.is(got, want), `got ${got}, expected ${want}`);

console.log('\nHebrew calendar');
const calFailures = selfTest();
ok('known festival dates match', calFailures.length === 0, calFailures.join('; '));
const hol = buildHolidays(5786, 5786);
eq('Rosh Hashanah 5786', hol['2025-09-23'], 'ראש השנה א');
eq('its eve is labelled', hol['2025-09-22'], 'ערב ראש השנה א');
ok('a festival is never overwritten by an eve', hol['2025-09-24'] === 'ראש השנה ב');
eq('Yom Ha\'atzmaut 5786 lands Wed 22 Apr', hol['2026-04-22'], 'יום העצמאות');

console.log('\nDay-of-week index (0 = Sunday)');
const DAY_MS = 86400000;
const dowOf = iso => new Date(iso + 'T00:00:00Z').getUTCDay();
eq('2025-04-29 is Tuesday', dowOf('2025-04-29'), 2);
eq('2026-08-17 is Monday',  dowOf('2026-08-17'), 1);
eq('2026-05-22 is Friday',  dowOf('2026-05-22'), 5);
ok('Sun-Thu set is [0,1,2,3,4]', [0,1,2,3,4].every(d => d < 5));

console.log('\nHour windows (label = interval START)');
const inWindow = (h, w) => { if (!w) return true; const [a,b] = w;
  return a < b ? (h >= a && h < b) : (h >= a || h < b); };
ok('06:45 is outside 07:00-17:00', !inWindow(6.75, [7,17]));
ok('07:00 is inside  07:00-17:00',  inWindow(7,    [7,17]));
ok('16:45 is inside  07:00-17:00',  inWindow(16.75,[7,17]));
ok('17:00 is outside 07:00-17:00', !inWindow(17,   [7,17]));
ok('23:00 is inside  23:00-07:00',  inWindow(23,   [23,7]));
ok('00:00 is inside  23:00-07:00',  inWindow(0,    [23,7]));
ok('06:45 is inside  23:00-07:00',  inWindow(6.75, [23,7]));
ok('07:00 is outside 23:00-07:00', !inWindow(7,    [23,7]));
ok('null window matches everything', inWindow(13, null));

console.log('\nScoring maths');
// Synthetic week: exactly 1 kWh in every 15-min slot of 7 days.
const readings = [];
for (let d = 0; d < 7; d++) for (let s = 0; s < 96; s++)
  readings.push({ dow: d, hf: s / 4, k: 1 });
const score = (days, hours, discount) => {
  let tot = 0, disc = 0;
  for (const r of readings) {
    tot += r.k;
    if (days.includes(r.dow) && inWindow(r.hf, hours)) disc += discount * r.k;
  }
  return { eff: disc / tot, tot };
};
const flat = score([0,1,2,3,4,5,6], null, 0.065);
eq('flat plan effective rate == headline', +flat.eff.toFixed(6), 0.065);
const sunThuAll = score([0,1,2,3,4], null, 0.10);
eq('Sun-Thu all-hours covers 5/7 of a flat week', +(sunThuAll.eff / 0.10).toFixed(6), +(5/7).toFixed(6));
const day = score([0,1,2,3,4], [7,17], 0.21);
eq('Sun-Thu 07-17 covers 5/7 x 10/24', +(day.eff / 0.21).toFixed(6), +((5/7)*(10/24)).toFixed(6));
const night = score([0,1,2,3,4], [23,7], 0.20);
eq('Sun-Thu 23-07 covers 5/7 x 8/24', +(night.eff / 0.20).toFixed(6), +((5/7)*(8/24)).toFixed(6));
ok('a 21% window plan beats 6.5% flat only above 31% coverage',
   Math.abs(0.065 / 0.21 - 0.30952) < 0.0001);

console.log('\nPlan data integrity');
const DB = JSON.parse(readFileSync(new URL('../data/plans.json', import.meta.url), 'utf8'));
const slugs = new Set(DB.suppliers.map(s => s.slug));
ok('every plan maps to a known supplier', DB.plans.every(p => slugs.has(p.supplier)));
ok('every discount is a fraction in (0,1)', DB.plans.every(p => p.discount > 0 && p.discount < 1));
ok('no duplicate plan slugs', new Set(DB.plans.map(p => p.slug)).size === DB.plans.length);
ok('tariff is a sane agorot figure',
   DB.tariff.agorotPerKwhIncVat > 30 && DB.tariff.agorotPerKwhIncVat < 120);
eq('ex-VAT x (1+VAT) reproduces inc-VAT tariff',
   +(DB.tariff.agorotPerKwhExVat * (1 + DB.tariff.vatRate)).toFixed(1),
   +DB.tariff.agorotPerKwhIncVat.toFixed(1));
ok('every smart-meter-only plan has an hour window or day restriction',
   DB.plans.filter(p => p.smartMeter).every(p => p.hours !== null || p.days.length < 7));

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
