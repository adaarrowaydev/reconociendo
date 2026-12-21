// Visitor's-eye check of the live pages that show the scraped data.
// Opens each page of widgets/list.js in a real browser (Playwright + Chromium), scrolls so Wix
// loads the widget, reads every trip card a visitor sees and compares it with the data file the
// widget loaded. Appends its section to data-check-report.md (the data-check workflow posts that
// report and opens a "[data-check]" issue on failure). Exits 1 when a hard check fails.
// Local run: npm install --no-save playwright && PW_CHANNEL=chrome node page-check.js
const fs = require('fs');
const { chromium } = require('playwright');
const WIDGETS = require('./widgets/list');

const RAW_BASE = process.env.DATA_BASE_URL || 'https://raw.githubusercontent.com/adaarrowaydev/reconociendo/refs/heads/main';
const REPORT = 'data-check-report.md';
const MESES = { Jan: 'ene', Feb: 'feb', Mar: 'mar', Apr: 'abr', May: 'may', Jun: 'jun', Jul: 'jul', Aug: 'ago', Sep: 'sept', Oct: 'oct', Nov: 'nov', Dec: 'dic' };
const fechaES = d => String(d || '').replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/, m => MESES[m]);
const dataNumber = s => parseFloat(String(s || '').replace(/[^0-9.]/g, '')) || 0;   // same as the widgets' parsePrice
const shownNumber = s => parseInt(String(s || '').replace(/[^0-9]/g, ''), 10) || 0; // "2,372 €" / "2.372 €" / "2372 €" -> 2372

const PRICE_RE = /^(\d{1,3}([.,\u00a0\u202f ]\d{3})*|\d+) €$/;
const DATE_RE = /^\d{1,2} (ene|feb|mar|abr|may|jun|jul|ago|sept|oct|nov|dic) \d{4}$/;
const SPOTS_RE = /^(1 plaza|([02-9]|\d{2,}) plazas)$/; // "1 plazas" is wrong

const failures = [];
const warnings = [];
const notes = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const examples = list => list.slice(0, 3).join('; ') + (list.length > 3 ? ` (+${list.length - 3} more)` : '');

async function findWidgetFrame(page, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        // Wix loads some embeds only when they scroll into view
        await page.evaluate(async () => {
            for (let y = 0; y < document.body.scrollHeight; y += 700) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 150)); }
        });
        const frame = page.frames().find(f => f.url().includes('filesusr.com/html/'));
        if (frame) return frame;
        await sleep(1000);
    }
    return null;
}

async function checkPage(browser, w, setup) {
    const label = w.page.replace('https://www.', '');
    const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        locale: 'es-ES',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    });
    if (setup) await setup(context); // test-page-check.js swaps the widget or data here
    const page = await context.newPage();
    const jsErrors = [];
    let loadedData = null;
    page.on('console', m => { if (m.type() === 'error' && (m.location().url || '').includes('filesusr')) jsErrors.push(m.text()); });
    page.on('response', async r => {
        if (r.url().includes(`/data/${w.data}`) && r.ok()) { try { loadedData = await r.json(); } catch { /* not JSON */ } }
    });
    try {
        const res = await page.goto(w.page, { waitUntil: 'domcontentloaded', timeout: 60000 });
        if (!res || res.status() >= 400) { failures.push(`${label}: page answered HTTP ${res ? res.status() : 'none'}`); return; }

        const frame = await findWidgetFrame(page, 45000);
        if (!frame) { failures.push(`${label}: no trips widget on the page (the Embed HTML block is missing or did not load)`); return; }
        const shownAddress = frame.url().split('?')[0];
        if (shownAddress !== w.embed) {
            failures.push(`${label}: the page now shows widget ${shownAddress}, not the one in widgets/list.js (it was re-pasted in Wix: update widgets/list.js and save its code in ${w.repoCopy})`);
        }

        try { await frame.waitForSelector('.wix-card', { timeout: 30000 }); } catch {
            const text = (await frame.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 120).replace(/\s+/g, ' ');
            failures.push(`${label}: the widget shows no trips (it says: "${text}")`);
            return;
        }
        await sleep(6000); // let photos load (the widget swaps a broken photo after 4 s)

        const cards = await frame.$$eval('.wix-card', els => els.map(c => {
            const img = c.querySelector('img');
            const txt = sel => (c.querySelector(sel)?.textContent || '').trim().replace(/\s+/g, ' ');
            return {
                name: txt('.wix-name'),
                date: txt('.wix-details strong'),
                price: txt('.wix-your-price'),
                crossed: txt('.original-price'),
                spots: txt('.spots-left'),
                badge: txt('.discount-badge'),
                img: img ? (img.currentSrc || img.src) : '',
                // complete + no width = the photo failed (a photo still loading lower on the page is not complete yet)
                imgBroken: !img || (img.complete && img.naturalWidth === 0),
            };
        }));

        if (!loadedData) {
            try { loadedData = await (await fetch(`${RAW_BASE}/data/${w.data}`)).json(); } catch { /* compared below */ }
        }
        const trips = (loadedData && loadedData.trips) || [];
        const byKey = new Map();
        for (const t of trips) {
            const k = `${t.name}|${fechaES(t.date)}`;
            if (!byKey.has(k)) byKey.set(k, []);
            byKey.get(k).push(t);
        }

        const bad = { price: [], date: [], spots: [], missing: [], priceDiff: [], offer: [], stock: [], broken: [] };
        for (const c of cards) {
            const id = `${c.name} ${c.date}`;
            if (!(PRICE_RE.test(c.price) || c.price === 'Consultar')) bad.price.push(`${id}: "${c.price}"`);
            if (!DATE_RE.test(c.date)) bad.date.push(`${c.name}: "${c.date}"`);
            if (!SPOTS_RE.test(c.spots)) bad.spots.push(`${id}: "${c.spots}"`);
            if (/unsplash\.com/.test(c.img)) bad.stock.push(c.name);
            else if (c.imgBroken) bad.broken.push(c.name);

            const group = byKey.get(`${c.name}|${c.date}`);
            if (!group) { if (trips.length) bad.missing.push(id); continue; }
            const want = group.map(t => Math.round(dataNumber(t.price)));
            const got = c.price === 'Consultar' ? 0 : shownNumber(c.price);
            if (!want.includes(got)) bad.priceDiff.push(`${id}: page ${c.price}, data ${want.join(' or ')} €`);
            if (c.badge) {
                const t = group.find(x => Math.round(dataNumber(x.price)) === got) || group[0];
                if (!(shownNumber(c.crossed) > got) || c.badge !== `-${t.discountPercentage}%`) bad.offer.push(`${id}: badge "${c.badge}", crossed "${c.crossed}"`);
            }
        }

        if (cards.length < w.minCards) failures.push(`${label}: only ${cards.length} trips shown (expected at least ${w.minCards})`);
        if (bad.price.length) failures.push(`${label}: ${bad.price.length} prices not shown as euros: ${examples(bad.price)}`);
        if (bad.date.length) failures.push(`${label}: ${bad.date.length} dates not in Spanish: ${examples(bad.date)}`);
        if (bad.spots.length) failures.push(`${label}: ${bad.spots.length} wrong "plazas" labels: ${examples(bad.spots)}`);
        if (bad.priceDiff.length) failures.push(`${label}: ${bad.priceDiff.length} prices differ from the data: ${examples(bad.priceDiff)}`);
        if (bad.offer.length) failures.push(`${label}: ${bad.offer.length} offers shown wrong: ${examples(bad.offer)}`);
        if (bad.missing.length) warnings.push(`${label}: ${bad.missing.length} trips shown that are not in the data file: ${examples(bad.missing)}`);
        if (bad.stock.length) warnings.push(`${label}: stock photo (no boat photo) for ${[...new Set(bad.stock)].join(', ')}`);
        if (bad.broken.length) warnings.push(`${label}: photo did not load for ${[...new Set(bad.broken)].join(', ')}`);
        if (jsErrors.length) warnings.push(`${label}: ${jsErrors.length} script errors in the widget: ${examples(jsErrors)}`);
        const offers = cards.filter(c => c.badge).length;
        notes.push(`${label}: ${cards.length} trips shown, ${offers} with an offer, compared with ${trips.length} trips in data/${w.data}`);
    } catch (e) {
        failures.push(`${label}: check crashed: ${e.message.split('\n')[0]}`);
    } finally {
        await context.close();
    }
}

module.exports = { checkPage, failures, warnings, notes };
if (require.main === module) (async () => {
    const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
    try {
        for (const w of WIDGETS) await checkPage(browser, w);
    } finally {
        await browser.close();
    }
    const lines = ['', failures.length ? `## Live pages: PROBLEMS FOUND (${failures.length})` : '## Live pages: ALL OK', ''];
    lines.push(...failures.map(f => `- ❌ ${f}`), ...warnings.map(w => `- ⚠️ ${w}`), ...notes.map(n => `- ✅ ${n}`));
    lines.push('', `_page-check.js run ${new Date().toISOString()}_`);
    const section = lines.join('\n') + '\n';
    fs.appendFileSync(REPORT, section);
    console.log(section);
    process.exit(failures.length ? 1 : 0);
})();
