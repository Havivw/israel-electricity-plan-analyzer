#!/usr/bin/env node
/**
 * Scrapes each supplier's own site and reports any drift from data/plans.json.
 *
 * DESIGN NOTE — this script deliberately does NOT rewrite plans.json.
 * None of the suppliers publish an API, most render plan terms via JavaScript,
 * and page markup changes without notice. A scraper that silently overwrote the
 * plan table could corrupt every number the app produces. So it only ever
 * REPORTS, and CI opens an issue for a human to confirm against the supplier.
 *
 * Two failure modes are kept strictly separate, because conflating them makes the
 * daily alert worthless:
 *   DRIFT       — the page loaded and readable plan text CONTRADICTS data/plans.json.
 *                 This is real signal and opens an issue.
 *   UNREACHABLE — bot protection, redirect loops, or a layout the extractor cannot
 *                 read. Says nothing about the plans. Reported, but never an issue,
 *                 or the alert becomes noise everyone learns to ignore.
 *
 * Exit codes: 0 = all good, 20 = real drift, 21 = only unreachable suppliers.
 *
 * Usage: node scripts/scrape.mjs [--json out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const plansPath = new URL('../data/plans.json', import.meta.url);
const DB = JSON.parse(readFileSync(plansPath, 'utf8'));

/** Each target extracts the raw plan text; we then look for the numbers we expect. */
const TARGETS = [
  { supplier: 'electra-power',  url: 'https://super-power.co.il/',                          anchor: /לילה פלוס|מסלול יום/ },
  { supplier: 'cellcom-energy', url: 'https://cellcom.co.il/production/Private/1/energy3/', anchor: /חסכון משתלם|חסכון ביום/ },
  { supplier: 'hot-energy',     url: 'https://www.hot.net.il/heb/HOTEnergy/',               anchor: /חוסכים בלילה|חוסכים ביום/ },
  { supplier: 'bezeq-energy',   url: 'https://www.bezeq.co.il/benergy/',                    anchor: /חוסכים חכם/ },
  { supplier: 'partner-power',  url: 'https://www.partner.co.il/n/partnerpower/lobby',      anchor: /המסלולים שלנו|חיות לילה/ },
  { supplier: 'pazgas',         url: 'https://www.pazgas.co.il/he/electricity/',            anchor: /קבוע|צבירה/ },
  { supplier: 'amisragas',      url: 'https://www.amisragas.co.il/amisragas-energy-electricity/', anchor: /הנחה|חשמל/ },
];

const pctOf = d => +(d * 100).toFixed(2);
/** Does `text` mention this discount, in any of the ways Israeli sites write it? */
function mentionsDiscount(text, discount) {
  const v = pctOf(discount);
  const variants = new Set([String(v), String(Math.round(v))]);
  if (Number.isInteger(v * 10)) variants.add(String(v).replace('.', ','));
  return [...variants].some(s => new RegExp(`(^|[^\\d.,])${s.replace('.', '[.,]')}\\s*%`).test(text));
}

const results = [], drift = [], unreachable = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({
  locale: 'he-IL',
  timezoneId: 'Asia/Jerusalem',
  viewport: { width: 1440, height: 900 },
  // A realistic desktop UA. A "bot"-shaped UA gets challenged or redirect-looped by
  // several of these sites when the request comes from a datacenter IP.
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
             '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  extraHTTPHeaders: { 'Accept-Language': 'he-IL,he;q=0.9,en;q=0.8' },
});
ctx.setDefaultTimeout(60000);

/** Load a page and return its visible text, retrying once on a transient failure. */
async function fetchText(url, anchor) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const page = await ctx.newPage();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // Client-rendered plan cards: wait for the anchor to appear rather than
      // guessing a fixed delay, then fall back to a settle period.
      await page.waitForFunction(
        re => new RegExp(re).test(document.body.innerText),
        anchor.source, { timeout: 20000 },
      ).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      const text = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
      await page.close();
      if (text.length > 200) return { text, attempt };
      lastErr = new Error(`page produced only ${text.length} chars of text`);
    } catch (err) {
      lastErr = err;
      await page.close().catch(() => {});
    }
    if (attempt === 1) await new Promise(r => setTimeout(r, 4000));
  }
  throw lastErr;
}

for (const t of TARGETS) {
  const supplier = DB.suppliers.find(s => s.slug === t.supplier);
  const plans = DB.plans.filter(p => p.supplier === t.supplier);
  const row = { supplier: t.supplier, name: supplier?.name ?? t.supplier, url: t.url };
  try {
    const { text, attempt } = await fetchText(t.url, t.anchor);
    row.chars = text.length;
    row.attempts = attempt;
    row.anchorFound = t.anchor.test(text);

    if (!row.anchorFound) {
      row.status = 'unreadable';
      unreachable.push(`${row.name}: page loaded (${text.length} chars) but no plan text matched — bot protection or a layout change. Says nothing about the plans themselves.`);
    } else {
      row.status = 'ok';
      row.checked = plans.map(p => {
        const found = mentionsDiscount(text, p.discount);
        if (!found) drift.push(`${row.name} / ${p.name}: ${pctOf(p.discount)}% not found on the page.`);
        return { plan: p.slug, discount: pctOf(p.discount), found };
      });
      // a discount we do NOT know about, advertised prominently
      const advertised = [...text.matchAll(/(\d{1,2}(?:[.,]\d)?)\s*%/g)]
        .map(m => parseFloat(m[1].replace(',', '.')))
        .filter(v => v >= 3 && v <= 30);
      const known = new Set(plans.flatMap(p => [pctOf(p.discount), ...(p.tiers ?? []).map(x => pctOf(x.discount))]));
      const unknown = [...new Set(advertised)].filter(v => !known.has(v) && !known.has(Math.round(v)));
      if (unknown.length) {
        row.unknownPercentages = unknown;
        drift.push(`${row.name}: page advertises ${unknown.join('%, ')}% which matches no plan on file — possible new plan.`);
      }
    }
  } catch (err) {
    row.status = 'unreachable';
    row.error = String(err.message || err).split('\n')[0].slice(0, 160);
    unreachable.push(`${row.name}: could not load — ${row.error}. Says nothing about the plans themselves.`);
  }
  results.push(row);
  console.log(`${row.status.padEnd(11)} ${row.name}`);
}

await browser.close();

const checked = results.filter(r => r.status === 'ok').length;
const report = {
  checkedAt: new Date().toISOString(),
  planDataVerifiedOn: DB.verifiedOn,
  suppliersRead: checked, suppliersTotal: TARGETS.length,
  results, drift, unreachable,
};
const jsonArg = process.argv.indexOf('--json');
if (jsonArg > -1 && process.argv[jsonArg + 1]) {
  writeFileSync(process.argv[jsonArg + 1], JSON.stringify(report, null, 2));
}

console.log(`\nRead ${checked}/${TARGETS.length} supplier pages.`);
if (unreachable.length) console.log('\nUNREACHABLE (not a plan change):\n  - ' + unreachable.join('\n  - '));

if (drift.length) {
  console.log('\nDRIFT DETECTED — readable pages that contradict data/plans.json:\n  - ' + drift.join('\n  - '));
  console.log('\nThese are signals to CHECK, not confirmed changes. Verify against the supplier');
  console.log('page yourself, then edit data/plans.json and bump verifiedOn.');
  process.exit(20);
}
if (unreachable.length) {
  console.log('\nNo contradictions found on the pages that could be read.');
  process.exit(21); // surfaced in the run summary, but never opens an issue
}
console.log('\nNo drift: every plan on file is still advertised as recorded.');
