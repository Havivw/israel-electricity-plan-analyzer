# Israeli Electricity Plan Analyzer

Compare every private electricity plan in Israel against **your own smart-meter data**, and see the answer in shekels per year rather than in advertised percentages.

Runs entirely in your browser. Your consumption file is never uploaded — there is no backend, no analytics and no tracking.

---

## Why this exists

Israeli suppliers advertise discounts of up to 21%, but almost all of the big ones apply only inside a narrow window — typically Sunday–Thursday, 07:00–17:00 or 23:00–07:00. A 21% discount that touches a third of your consumption is worth less than a flat 6.5% that touches all of it.

The arithmetic that decides it is:

```
effective saving = headline discount × share of your kWh inside the window
```

That share depends entirely on your own household, which is why the only honest way to answer "which plan is cheapest for me" is to run every plan against your real meter data.

A useful consequence: because most windows are Sunday–Thursday only, the coverage term is capped by how much of your consumption falls on weekdays at all. If that is 67%, then **no Sun–Thu plan below ~10% headline can ever beat a 6.5% all-week flat rate**, no matter how you shift your usage.

## What it does that comparison sites generally don't

| | |
|---|---|
| **Reports shekels, not percentages** | "7%" means nothing on its own; ₪694/year does. |
| **Shows eligibility conditions** | Several top-ranked plans are gated — you must already be a gas or telecom customer of that supplier. Flagged on the result, and filterable. |
| **Models holidays and eves** | Time-of-use discounts generally don't apply on חג or ערב חג. The nine statutory rest days plus their eves are computed from the Hebrew calendar; ~16 land on Sun–Thu each year, where they actually cost you discount. |
| **Handles the night-window ambiguity** | A 23:00–07:00 Sun–Thu plan means nights *beginning* Sun–Thu ("until 07:00 the next day"). Matching on each reading's calendar date instead mis-credits Saturday night and drops Thursday night. Toggle between both readings. |
| **Warns about seasonal bias** | Analysing 3 months and scaling to a year inflates the result if that period is peak summer. |
| **Surfaces service reputation** | Alongside the money, with explicit caveats about sample size and self-selection. |

## Quick start

```bash
git clone <this repo>
cd israel-electricity-plan-analyzer
npm run build          # regenerates holidays + builds index.html
open index.html        # no server needed — it is one self-contained file
```

Then get your data:

1. Sign in to your personal area at [חברת החשמל](https://www.iec.co.il/consumption-info-menu).
2. Request the consumption file (נתוני צריכה) for the last 12 months. It arrives by email within minutes.
3. Drop the CSV onto the page.

By default your readings are held **in the tab only** — close it and they are gone. Tick *"remember my readings in this browser"* on the upload screen if you would rather not re-upload each visit; that stores them in `localStorage` on your machine. Either way nothing is transmitted. "Forget my data" erases anything stored.

> **No smart meter?** Only flat-discount plans are available to you. The table marks the rest as unavailable — switch the *Meter* control to *Basic*.

## How it works

```
data/plans.json ──┐
data/holidays.json├─→ scripts/build.mjs ─→ index.html   (one self-contained file)
src/index.template.html ─┘
```

`data/plans.json` is the single source of truth for plan terms, the IEC tariff and supplier reputation. `scripts/build.mjs` validates it and inlines it into the template. Validation is strict — an out-of-range discount, an unknown supplier or a malformed hour window **fails the build** rather than shipping bad numbers.

The app is deliberately one file with no dependencies, so it works from `file://` by double-clicking as well as from GitHub Pages.

### Scoring

For every 15-minute reading, the highest-discount matching period wins. Then:

```
effective rate = Σ (discount × kWh in that period) / total kWh
₪ per year     = effective rate × annual kWh × tariff
```

Savings apply to the **energy component** (רכיב הצריכה) only. The fixed monthly standing charge is never discounted by anyone — it cancels out of the comparison, but it means your total-bill saving is slightly below the percentage shown.

### Data model

Days are `0 = Sunday … 6 = Saturday`. Hour windows are `[start, end)`, wrapping when `start > end`. CSV timestamps are the **start** of each interval (מועד תחילת הפעימה), so a reading at 16:45 falls inside a 07:00–17:00 window.

```jsonc
{
  "slug": "electra-day",
  "supplier": "electra-power",
  "name": "מסלול יום",
  "discount": 0.21,              // fraction, not percent
  "days": [0,1,2,3,4],           // Sun–Thu
  "hours": [7,17],               // null = all hours
  "smartMeter": true,
  "holidayExclusion": "assumed", // none | documented | assumed
  "condition": null,             // eligibility gate, shown to the user
  "tiers": null                  // optional tenure ladder
}
```

`holidayExclusion` is deliberately three-valued. `documented` means the supplier states the clause in writing; `assumed` means it is standard contract language but unverified for that supplier. The UI lets you apply the exclusion narrowly, broadly, or not at all, so you can see the spread rather than trusting one interpretation.

## Automation

**`.github/workflows/update-plans.yml`** — runs daily at **10:00 Israel time**, regenerates holidays, rebuilds, then checks every supplier site for drift.

GitHub cron is UTC-only and Israel alternates between UTC+2 and UTC+3, so the job fires at both 07:00 and 08:00 UTC and the first step drops whichever run is not actually 10:00 in `Asia/Jerusalem`. Exactly one real run per day, year round.

**The scraper never rewrites `data/plans.json`.** No supplier publishes an API, most render plan terms in JavaScript, and markup changes without notice. A scraper that silently overwrote the plan table could corrupt every number the app produces. So `scripts/scrape.mjs` only ever *reports*, and CI opens a `plan-drift` issue for a human to confirm against the supplier.

```bash
npm run scrape   # exit 0 = no drift, 20 = drift detected
```

**`.github/workflows/pages.yml`** — deploys to GitHub Pages on push to `main`, rebuilding from `data/` rather than trusting the committed `index.html`, so a hand-edited `plans.json` can never ship unvalidated.

## Updating plan data by hand

1. Open the supplier's own site — **not** a comparison site. Several are affiliate operations and at least one publishes plan terms that contradict the supplier's own page.
2. Edit `data/plans.json` and bump `verifiedOn`.
3. `npm test && npm run build`

## Tests

```bash
npm test
```

Covers the parts that fail silently: the Hebrew calendar (against independently known Gregorian dates), the day-of-week index, hour-window boundary conditions, the scoring maths against a synthetic flat week with analytically known answers, and plan-data integrity.

## Privacy

`.gitignore` excludes `*.csv` and `meterdata*`. IEC exports contain your name, address, contract number and full consumption history — **never commit one**.

The app has no backend, no analytics and no third-party requests. Persisting your readings is **opt-in**: the "remember" box on the upload screen is unticked by default, so consumption data is never written to disk unless you ask. When it is stored it lives in `localStorage` on your own device and is erased by "Forget my data".

## Accuracy and limits

- Plan terms were verified against each supplier's own website. Suppliers change terms without notice — the daily job exists to catch that, but treat `verifiedOn` as the real date of truth.
- The tariff (63.52 ag/kWh incl. VAT) affects every plan proportionally, so a stale tariff changes the shekel amounts but never the ranking.
- Holiday exclusion beyond the documented cases is an assumption, exposed as a control rather than hardcoded.
- The IEC export is a flat 96-slots-per-day grid and does not represent DST transition days. Windows are evaluated on the CSV's own wall-clock labels, which is what supplier contracts reference.
- Reputation data is weak evidence and is presented as such. It is not scored into the ranking — with sample sizes ranging from 7 votes to 3,000, and none measuring the electricity arm specifically, any numeric weight would be false precision.

## Contributing

Plan corrections are the most valuable contribution. Please cite the supplier's own page and include the date you checked.

## Licence

MIT.

Not affiliated with, endorsed by, or sponsored by any electricity supplier or the Israel Electric Corporation. This tool receives no payment from any supplier and the ranking has no commercial input.
