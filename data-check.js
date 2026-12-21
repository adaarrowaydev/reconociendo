// Deterministic accuracy checks for the scraped data shown on
// buceogalapagos.com (liveaboards, otros-destinos) and viajespiqueroazul.com (viajes-de-buceo).
// Run by .github/workflows/data-check.yml. Writes data-check-report.md and
// exits non-zero when any hard check fails (the workflow then opens/updates
// a "[data-check]" issue).
const axios = require('axios');
const fs = require('fs');

// DATA_BASE_URL lets a local test point the check at other data files (default: the live repo)
const RAW_BASE = process.env.DATA_BASE_URL || 'https://raw.githubusercontent.com/adaarrowaydev/reconociendo/refs/heads/main';
// The Wix "Embed HTML" widgets that read the data. Wix gives a widget a NEW address
// each time its code is pasted again in the editor, and the OLD address keeps
// answering, so a 200 here does not prove the page still shows this widget.
// After a re-paste: open the page in a browser, copy the iframe's src here, and
// save the new code in widgets/ (the drift warning below compares the two).
const WIDGETS = [
    {
        page: 'https://www.buceogalapagos.com/liveaboards',
        embed: 'https://www-buceogalapagos-com.filesusr.com/html/592c09_6ee482036912371b83e174cb9ca20f18.html',
        data: 'reconocido-data.json',
        repoCopy: 'widgets/buceogalapagos-liveaboards.html',
    },
    {
        page: 'https://www.buceogalapagos.com/otros-destinos',
        embed: 'https://www-buceogalapagos-com.filesusr.com/html/592c09_a7772d6b3982471bb1196329c46b3028.html',
        data: 'emperor-data.json',
        repoCopy: 'widgets/buceogalapagos-otros-destinos.html',
    },
    {
        page: 'https://www.viajespiqueroazul.com/viajes-de-buceo',
        embed: 'https://www-viajespiqueroazul-com.filesusr.com/html/592c09_166f4f475b47a58dc29faf8288715536.html',
        data: 'emperor-data.json',
        repoCopy: 'widgets/viajespiqueroazul-viajes-de-buceo.html',
    },
];
const MARKUP = 1.15;            // must match CONFIG.markup in la-reconocedor.js
const MAX_AGE_HOURS = 24;       // scraper runs 3x/day
const EMPEROR_MAX_AGE_HOURS = 48;
const MIN_TRIPS = 100;          // baseline is ~350-400
const SPOTCHECK_MONTHS = 3;
const DELAY_MS = 3000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

const failures = [];
const warnings = [];
const notes = [];

const money = s => Number(String(s).replace(/[^0-9.]/g, ''));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = url => axios.get(url, {
    timeout: 30000,
    validateStatus: () => true,
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }
});

async function checkData() {
    const res = await get(`${RAW_BASE}/data/reconocido-data.json?t=${Date.now()}`);
    if (res.status !== 200) {
        failures.push(`Data JSON not reachable: HTTP ${res.status} from raw.githubusercontent`);
        return null;
    }
    const d = res.data;
    const ageH = (Date.now() - new Date(d.lastUpdated).getTime()) / 3600e3;
    if (!(ageH >= 0 && ageH < MAX_AGE_HOURS)) {
        failures.push(`Data is stale: lastUpdated ${d.lastUpdated} (${ageH.toFixed(1)}h old, limit ${MAX_AGE_HOURS}h) — scraper likely broken`);
    }
    if (!Array.isArray(d.trips) || d.trips.length < MIN_TRIPS) {
        failures.push(`Trip count suspicious: ${d.trips ? d.trips.length : 'none'} trips (expected > ${MIN_TRIPS})`);
    }
    if (!d.trips) return d;

    const required = ['name', 'date', 'duration', 'price', 'originalPrice', 'yourPrice', 'availability'];
    let fieldBad = 0, markupBad = 0, priceBad = 0, dateBad = 0;
    const examples = [];
    for (const t of d.trips) {
        if (required.some(k => t[k] === undefined || t[k] === null || t[k] === '')) {
            fieldBad++;
            if (examples.length < 5) examples.push(`missing field: ${t.name || '?'} ${t.date || ''}`);
            continue;
        }
        // Mirrors la-reconocedor.js: yourPrice = crossedRate when discounted,
        // else originalPrice * markup.
        const expected = money(t.crossedRate) > 0 ? money(t.crossedRate) : t.originalPrice * MARKUP;
        if (Math.abs(money(t.yourPrice) - expected) > 0.02) {
            markupBad++;
            if (examples.length < 5) examples.push(`markup: ${t.name} ${t.date} yourPrice ${t.yourPrice} != expected ${expected.toFixed(2)}`);
        }
        if (money(t.price) !== t.originalPrice) {
            priceBad++;
            if (examples.length < 5) examples.push(`price mismatch: ${t.name} ${t.date} price ${t.price} vs originalPrice ${t.originalPrice}`);
        }
        const ts = Date.parse(t.date);
        if (isNaN(ts)) {
            dateBad++;
            if (examples.length < 5) examples.push(`unparseable date: ${t.name} "${t.date}"`);
        } else if (ts < Date.now() - 7 * 86400e3) {
            dateBad++;
            if (examples.length < 5) examples.push(`past trip still listed: ${t.name} ${t.date}`);
        }
    }
    const total = fieldBad + markupBad + priceBad + dateBad;
    if (total > 0) {
        failures.push(`${total} trip-level violations (fields ${fieldBad}, markup ${markupBad}, price ${priceBad}, dates ${dateBad}):\n  - ${examples.join('\n  - ')}`);
    } else {
        notes.push(`All ${d.trips.length} trips pass field/markup/price/date checks`);
    }
    return d;
}

async function checkWidgets() {
    for (const w of WIDGETS) {
        const page = await get(w.page);
        if (page.status !== 200) {
            failures.push(`Live page ${w.page} returned HTTP ${page.status}`);
        } else {
            notes.push(`Live page ${w.page} is up (HTTP 200)`);
        }
        const embed = await get(w.embed);
        if (embed.status !== 200) {
            failures.push(`Widget of ${w.page} returned HTTP ${embed.status} — it was removed or re-pasted in the Wix editor (update WIDGETS in data-check.js with the new iframe address)`);
            continue;
        }
        const html = String(embed.data);
        if (!html.includes(`raw.githubusercontent.com/adaarrowaydev/reconociendo/refs/heads/main/data/${w.data}`)) {
            failures.push(`Widget of ${w.page} no longer reads data/${w.data} from the reconociendo repo`);
            continue;
        }
        notes.push(`Widget of ${w.page} answers and reads data/${w.data}`);
        try {
            const repoCopy = fs.readFileSync(`${__dirname}/${w.repoCopy}`, 'utf8');
            if (repoCopy.trim() !== html.trim()) {
                warnings.push(`Widget of ${w.page} differs from ${w.repoCopy} (it was edited in Wix: save the live code into the repo)`);
            }
        } catch { /* repo copy missing — skip drift check */ }
    }
}

async function spotCheckSource(d) {
    if (!d || !Array.isArray(d.trips)) return;
    const byMonth = new Map();
    for (const t of d.trips) {
        const ts = Date.parse(t.date);
        if (isNaN(ts)) continue;
        const dt = new Date(ts);
        const key = `${dt.toLocaleString('en-US', { month: 'long' }).toLowerCase()}/${dt.getFullYear()}`;
        if (!byMonth.has(key)) byMonth.set(key, new Set());
        byMonth.get(key).add(t.name);
    }
    let checked = 0;
    for (const [key, names] of byMonth) {
        if (checked >= SPOTCHECK_MONTHS) break;
        checked++;
        const res = await get(`https://www.liveaboard.com/diving/search/galapagos/${key}`);
        if (res.status !== 200) {
            notes.push(`Spot-check ${key}: INCONCLUSIVE (liveaboard.com HTTP ${res.status})`);
            await sleep(DELAY_MS);
            continue;
        }
        const html = String(res.data);
        const sample = [...names].slice(0, 5);
        const found = sample.filter(n => html.includes(n));
        if (found.length === 0) {
            failures.push(`Spot-check ${key}: none of ${sample.length} scraped boat names (${sample.join(', ')}) appear on the source page — parsing drift likely`);
        } else if (found.length < sample.length) {
            warnings.push(`Spot-check ${key}: only ${found.length}/${sample.length} boat names found on source page (missing: ${sample.filter(n => !found.includes(n)).join(', ')})`);
        } else {
            notes.push(`Spot-check ${key}: ${found.length}/${sample.length} boat names confirmed on source`);
        }
        await sleep(DELAY_MS);
    }
}

// emperor-data.json feeds two widgets (otros-destinos and viajespiqueroazul.com), so
// stale or wrong data is a failure. Its scraper step may still fail on its own in
// the collector workflow: the old file then stays, and this check reports it.
async function checkEmperor() {
    const res = await get(`${RAW_BASE}/data/emperor-data.json?t=${Date.now()}`);
    if (res.status !== 200) {
        failures.push(`emperor-data.json not reachable (HTTP ${res.status})`);
        return;
    }
    const d = res.data;
    const ageH = (Date.now() - new Date(d.lastUpdated).getTime()) / 3600e3;
    if (!(ageH >= 0 && ageH < EMPEROR_MAX_AGE_HOURS)) {
        failures.push(`emperor-data.json is stale: lastUpdated ${d.lastUpdated} (${ageH.toFixed(1)}h old, limit ${EMPEROR_MAX_AGE_HOURS}h) — Emperor scraper likely failing (see the Reconocimiento run log)`);
    } else {
        notes.push('emperor-data.json is fresh');
    }
    if (!Array.isArray(d.trips) || d.trips.length < MIN_TRIPS) {
        failures.push(`Emperor trip count suspicious: ${d.trips ? d.trips.length : 'none'} trips (expected > ${MIN_TRIPS})`);
        return;
    }
    if (d.currency !== 'EUR' || d.trips.some(t => t.price && !String(t.price).startsWith('€'))) {
        failures.push(`emperor-data.json is not all in EUR (currency field "${d.currency}")`);
    }
    await spotCheckEmperor(d);
}

// Compares the saved Emperor prices with emperordivers.com right now (in EUR, with
// offers), for next month of two destinations. The site's own currency
// switch is used, the same way the scraper does it.
async function spotCheckEmperor(d) {
    let emperor;
    try {
        emperor = require('./emperor-reconocedor.js');
    } catch (err) {
        warnings.push(`Emperor spot-check skipped: ${err.message}`);
        return;
    }
    const saved = new Map(d.trips.map(t => [t.packId, t]));
    // Next month: always has a full set of departures (late in a month the current one may not)
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    let session;
    try {
        session = await emperor.openSession();
    } catch (err) {
        failures.push(`Emperor spot-check: could not open a EUR session on emperordivers.com (${err.message})`);
        return;
    }
    for (const key of ['egypt', 'maldives']) {
        const dest = emperor.DESTINATIONS[key];
        let live;
        try {
            live = await emperor.fetchMonth(session, dest, next.getMonth() + 1, next.getFullYear());
        } catch (err) {
            (err.fatal ? failures : warnings).push(`Emperor spot-check ${dest.label}: ${err.message}`);
            continue;
        }
        const pairs = live.filter(t => saved.has(t.packId)).map(t => [t, saved.get(t.packId)]);
        if (pairs.length === 0) {
            notes.push(`Emperor spot-check ${dest.label}: INCONCLUSIVE (no departure of this month in both the site and the saved data)`);
            continue;
        }
        const off = pairs.filter(([l, s]) => Math.abs(l.originalPrice - s.originalPrice) > 0.01 * l.originalPrice);
        const examples = off.slice(0, 3).map(([l, s]) => `${l.name} ${l.date}: site ${l.price}, saved ${s.price}`).join('; ');
        if (off.length > pairs.length / 2) {
            failures.push(`Emperor spot-check ${dest.label}: ${off.length}/${pairs.length} prices differ from emperordivers.com (${examples})`);
        } else if (off.length) {
            warnings.push(`Emperor spot-check ${dest.label}: ${off.length}/${pairs.length} prices differ (an offer may have started or ended since the last scrape: ${examples})`);
        } else {
            notes.push(`Emperor spot-check ${dest.label}: ${pairs.length}/${pairs.length} prices match emperordivers.com`);
        }
        await sleep(DELAY_MS);
    }
}

(async () => {
    const d = await checkData();
    await checkWidgets();
    await spotCheckSource(d);
    await checkEmperor();

    const lines = [];
    if (failures.length) {
        lines.push(`## PROBLEMS FOUND (${failures.length})`, '', ...failures.map(f => `- ❌ ${f}`));
    } else {
        lines.push('## ALL OK');
    }
    if (warnings.length) lines.push('', '### Warnings', ...warnings.map(w => `- ⚠️ ${w}`));
    if (notes.length) lines.push('', '### Checks passed', ...notes.map(n => `- ✅ ${n}`));
    lines.push('', `_data-check.js run ${new Date().toISOString()}_`);
    const report = lines.join('\n');
    fs.writeFileSync('data-check-report.md', report);
    console.log(report);
    process.exit(failures.length ? 1 : 0);
})();
