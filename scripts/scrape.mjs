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
 * Exit codes: 0 = no drift, 20 = drift detected, 1 = scrape error.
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

const results = [], drift = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({
  locale: 'he-IL',
  userAgent: 'Mozilla/5.0 (compatible; plan-checker/1.0; +https://github.com/)',
});
ctx.setDefaultTimeout(45000);

for (const t of TARGETS) {
  const supplier = DB.suppliers.find(s => s.slug === t.supplier);
  const plans = DB.plans.filter(p => p.supplier === t.supplier);
  const page = await ctx.newPage();
  const row = { supplier: t.supplier, name: supplier?.name ?? t.supplier, url: t.url };
  try {
    await page.goto(t.url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500); // let client-rendered plan cards settle
    const text = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
    row.chars = text.length;
    row.anchorFound = t.anchor.test(text);

    if (!row.anchorFound) {
      row.status = 'unreadable';
      drift.push(`${row.name}: page loaded but no plan text matched — layout may have changed, or it needs interaction.`);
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
    row.status = 'error';
    row.error = String(err.message || err).slice(0, 200);
    drift.push(`${row.name}: scrape failed — ${row.error}`);
  }
  await page.close();
  results.push(row);
  console.log(`${row.status.padEnd(11)} ${row.name}`);
}

await browser.close();

const report = { checkedAt: new Date().toISOString(), planDataVerifiedOn: DB.verifiedOn, results, drift };
const jsonArg = process.argv.indexOf('--json');
if (jsonArg > -1 && process.argv[jsonArg + 1]) {
  writeFileSync(process.argv[jsonArg + 1], JSON.stringify(report, null, 2));
}

if (drift.length) {
  console.log('\nDRIFT DETECTED:\n  - ' + drift.join('\n  - '));
  console.log('\nThese are signals to CHECK, not confirmed changes. Verify against the supplier');
  console.log('page yourself, then edit data/plans.json and bump verifiedOn.');
  process.exit(20);
}
console.log('\nNo drift: every plan on file is still advertised as recorded.');
