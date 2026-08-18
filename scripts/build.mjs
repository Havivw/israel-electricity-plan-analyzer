#!/usr/bin/env node
/**
 * Builds index.html from src/index.template.html + data/*.json.
 *
 * The app ships as ONE self-contained file so it works from file:// (double-click)
 * as well as from GitHub Pages. data/plans.json stays the single source of truth;
 * this script inlines it.
 *
 * Usage: node scripts/build.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const template = read('src/index.template.html');
const plans    = JSON.parse(read('data/plans.json'));
const holidays = JSON.parse(read('data/holidays.json'));

/* ---- validate before writing: a bad plans.json must not ship silently ---- */
const errors = [];
const supplierSlugs = new Set(plans.suppliers.map(s => s.slug));
if (!(plans.tariff?.agorotPerKwhIncVat > 0)) errors.push('tariff.agorotPerKwhIncVat must be > 0');
if (!plans.plans?.length) errors.push('no plans defined');

const seen = new Set();
for (const p of plans.plans ?? []) {
  const at = `plan "${p.slug}"`;
  if (seen.has(p.slug)) errors.push(`${at}: duplicate slug`);
  seen.add(p.slug);
  if (!supplierSlugs.has(p.supplier)) errors.push(`${at}: unknown supplier "${p.supplier}"`);
  if (!(p.discount > 0 && p.discount < 1)) errors.push(`${at}: discount must be a fraction in (0,1), got ${p.discount}`);
  if (!Array.isArray(p.days) || !p.days.length || p.days.some(d => !Number.isInteger(d) || d < 0 || d > 6))
    errors.push(`${at}: days must be integers 0-6 (0 = Sunday)`);
  if (p.hours !== null) {
    if (!Array.isArray(p.hours) || p.hours.length !== 2) errors.push(`${at}: hours must be null or [start,end]`);
    else if (p.hours.some(h => !Number.isInteger(h) || h < 0 || h > 24)) errors.push(`${at}: hours out of range`);
    else if (p.hours[0] === p.hours[1]) errors.push(`${at}: empty hour window`);
  }
  if (!['none', 'documented', 'assumed'].includes(p.holidayExclusion))
    errors.push(`${at}: holidayExclusion must be none|documented|assumed`);
  if (p.tiers) {
    if (!Array.isArray(p.tiers) || !p.tiers.length) errors.push(`${at}: tiers must be a non-empty array`);
    else for (const t of p.tiers)
      if (!(t.discount > 0 && t.discount < 1)) errors.push(`${at}: tier "${t.label}" discount out of range`);
  }
}
const holKeys = Object.keys(holidays);
if (holKeys.length < 50) errors.push(`holidays.json only has ${holKeys.length} entries — run scripts/holidays.mjs`);
if (holKeys.some(k => !/^\d{4}-\d{2}-\d{2}$/.test(k))) errors.push('holidays.json has a malformed date key');

if (errors.length) {
  console.error('Build FAILED — data validation errors:\n  - ' + errors.join('\n  - '));
  process.exit(1);
}

let commit = 'local';
try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore','pipe','ignore'] }).toString().trim(); }
catch { /* not a git checkout yet */ }

const build = {
  builtAt: new Date().toISOString().slice(0, 10),
  reviewsOn: plans.verifiedOn,
  commit,
  repo: process.env.REPO_URL || 'https://github.com/',
};

const out = template
  .replace('__PLANS__', JSON.stringify(plans))
  .replace('__HOLIDAYS__', JSON.stringify(holidays))
  .replace('__BUILD__', JSON.stringify(build));

for (const token of ['__PLANS__', '__HOLIDAYS__', '__BUILD__']) {
  if (out.includes(token)) { console.error(`Build FAILED — ${token} was not substituted`); process.exit(1); }
}

writeFileSync(new URL('../index.html', import.meta.url), out);
console.log(`Built index.html — ${plans.plans.length} plans, ${plans.suppliers.length} suppliers, ` +
            `${holKeys.length} holiday days, ${(out.length/1024).toFixed(0)} KB`);
