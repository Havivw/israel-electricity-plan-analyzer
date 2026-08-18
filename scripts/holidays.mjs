#!/usr/bin/env node
/**
 * Generates Israeli statutory rest days + their eves, straight from the Hebrew
 * calendar. No dependencies and no network: the Hebrew calendar is a fixed
 * arithmetic calendar (Dershowitz & Reingold, "Calendrical Calculations"), so
 * these dates are computed, never scraped or hand-typed.
 *
 * The nine statutory rest days (חוק שעות עבודה ומנוחה):
 *   Rosh Hashanah I & II, Yom Kippur, Sukkot I, Shemini Atzeret,
 *   Pesach I, Shvi'i shel Pesach, Shavuot, Yom Ha'atzmaut.
 * Chol HaMoed is a normal working period and is deliberately NOT included.
 *
 * Usage:  node scripts/holidays.mjs [startHebrewYear] [endHebrewYear] > data/holidays.json
 */

const HEBREW_EPOCH = -1373427; // in Rata Die; RD 1 === 0001-01-01 (proleptic Gregorian)

const isLeap = y => ((7 * y + 1) % 19) < 7;
const lastMonthOfYear = y => (isLeap(y) ? 13 : 12);

function elapsedDays(year) {
  const monthsElapsed = Math.floor((235 * year - 234) / 19);
  const partsElapsed = 12084 + 13753 * monthsElapsed;
  let day = 29 * monthsElapsed + Math.floor(partsElapsed / 25920);
  if (((3 * (day + 1)) % 7) < 3) day += 1;
  return day;
}

function yearLengthCorrection(year) {
  const a = elapsedDays(year - 1), b = elapsedDays(year), c = elapsedDays(year + 1);
  if (c - b === 356) return 2;
  if (b - a === 382) return 1;
  return 0;
}

const newYear = y => HEBREW_EPOCH + elapsedDays(y) + yearLengthCorrection(y);
const yearDays = y => newYear(y + 1) - newYear(y);

function lastDayOfMonth(year, month) {
  if ([2, 4, 6, 10, 13].includes(month)) return 29;
  if (month === 12 && !isLeap(year)) return 29;
  if (month === 8 && yearDays(year) % 10 !== 5) return 29; // short Heshvan
  if (month === 9 && yearDays(year) % 10 === 3) return 29; // short Kislev
  return 30;
}

/** Hebrew (year, month, day) -> Rata Die. Months: 1=Nisan … 7=Tishri … 13=Adar II */
function hebrewToFixed(year, month, day) {
  let sum = 0;
  if (month < 7) {
    for (let m = 7; m <= lastMonthOfYear(year); m++) sum += lastDayOfMonth(year, m);
    for (let m = 1; m < month; m++) sum += lastDayOfMonth(year, m);
  } else {
    for (let m = 7; m < month; m++) sum += lastDayOfMonth(year, m);
  }
  return newYear(year) + sum + day - 1;
}

const DAY_MS = 86400000;
/** Rata Die -> ISO yyyy-mm-dd. RD 1 is 0001-01-01, which is Date.UTC epoch - 719162 days. */
const fixedToISO = rd => new Date((rd - 719163) * DAY_MS).toISOString().slice(0, 10);
const isoToWeekday = iso => new Date(iso + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
const shiftISO = (iso, n) =>
  new Date(new Date(iso + 'T00:00:00Z').getTime() + n * DAY_MS).toISOString().slice(0, 10);

const FESTIVALS = [
  [7,  1, 'ראש השנה א'],
  [7,  2, 'ראש השנה ב'],
  [7, 10, 'יום כיפור'],
  [7, 15, 'סוכות'],
  [7, 22, 'שמיני עצרת'],
  [1, 15, 'פסח א'],
  [1, 21, 'שביעי של פסח'],
  [3,  6, 'שבועות'],
];

/**
 * Yom Ha'atzmaut is 5 Iyar, but is moved to avoid Shabbat desecration:
 * Fri -> back to Thu, Sat -> back to Thu, Mon -> forward to Tue.
 */
function independenceDay(hebrewYear) {
  const iso = fixedToISO(hebrewToFixed(hebrewYear, 2, 5));
  const wd = isoToWeekday(iso); // 0=Sun … 5=Fri, 6=Sat
  if (wd === 5) return shiftISO(iso, -1);
  if (wd === 6) return shiftISO(iso, -2);
  if (wd === 1) return shiftISO(iso, +1);
  return iso;
}

export function buildHolidays(fromHebrewYear, toHebrewYear) {
  const out = {};
  for (let hy = fromHebrewYear; hy <= toHebrewYear; hy++) {
    const days = FESTIVALS.map(([m, d, name]) => [fixedToISO(hebrewToFixed(hy, m, d)), name]);
    days.push([independenceDay(hy), 'יום העצמאות']);
    for (const [iso, name] of days) {
      out[iso] = name;
      const eve = shiftISO(iso, -1);
      if (!(eve in out)) out[eve] = 'ערב ' + name; // a festival never becomes an eve
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Self-test against independently known Gregorian dates. */
export function selfTest() {
  const expect = {
    '5786-7-1':  '2025-09-23', // Rosh Hashanah 5786
    '5786-7-10': '2025-10-02', // Yom Kippur 5786
    '5786-1-15': '2026-04-02', // Pesach I 5786
    '5786-3-6':  '2026-05-22', // Shavuot 5786
    '5785-3-6':  '2025-06-02', // Shavuot 5785
  };
  const failures = [];
  for (const [key, want] of Object.entries(expect)) {
    const [y, m, d] = key.split('-').map(Number);
    const got = fixedToISO(hebrewToFixed(y, m, d));
    if (got !== want) failures.push(`${key}: got ${got}, expected ${want}`);
  }
  if (isoToWeekday('2026-08-17') !== 1) failures.push('weekday mapping: 2026-08-17 should be Monday');
  return failures;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const failures = selfTest();
  if (failures.length) {
    console.error('Hebrew calendar self-test FAILED:\n  ' + failures.join('\n  '));
    process.exit(1);
  }
  const from = Number(process.argv[2]) || 5785;
  const to   = Number(process.argv[3]) || 5795;
  process.stdout.write(JSON.stringify(buildHolidays(from, to), null, 0));
}
