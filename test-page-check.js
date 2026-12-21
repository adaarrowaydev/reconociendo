// Tests for page-check.js: each case loads the real live page but swaps the widget code or the
// data in the browser (nothing changes on the site), then checks that page-check finds the problem.
// Run: npm install --no-save playwright && PW_CHANNEL=chrome node test-page-check.js
const { execSync } = require('child_process');
const { chromium } = require('playwright');
const pc = require('./page-check');
const WIDGETS = require('./widgets/list');

const galapagos = WIDGETS[0];
// The widget code from before the 2026-12-21 fix: English dates and "1 plazas"
const oldWidget = execSync('git show 7199b36:widgets/buceogalapagos-liveaboards.html', { cwd: __dirname }).toString();

const CASES = [
    {
        name: 'old widget code: English dates and "1 plazas" are caught',
        w: galapagos,
        setup: ctx => ctx.route(`${galapagos.embed}*`, r => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: oldWidget })),
        expect: [/dates not in Spanish/, /wrong "plazas" labels/],
    },
    {
        name: 'data file missing: "no trips" is caught',
        w: galapagos,
        setup: ctx => ctx.route('**/data/reconocido-data.json*', r => r.fulfill({ status: 404, body: 'Not Found' })),
        expect: [/the widget shows no trips|only 0 trips/],
    },
    {
        name: 'widget re-pasted in Wix (address changed): caught',
        w: { ...galapagos, embed: 'https://www-buceogalapagos-com.filesusr.com/html/000000_old.html' },
        expect: [/the page now shows widget/],
    },
    {
        name: 'live page as it is: no problem',
        w: galapagos,
        expect: [],
    },
];

(async () => {
    const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
    let failed = 0;
    for (const c of CASES) {
        pc.failures.length = 0; pc.warnings.length = 0; pc.notes.length = 0;
        await pc.checkPage(browser, c.w, c.setup);
        const got = pc.failures.join('\n');
        const ok = c.expect.length ? c.expect.every(re => re.test(got)) : pc.failures.length === 0;
        if (!ok) failed++;
        console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}${ok ? '' : `\n  failures were: ${got || '(none)'}`}`);
    }
    await browser.close();
    console.log(failed ? `${failed} of ${CASES.length} cases FAILED` : `all ${CASES.length} cases passed`);
    process.exit(failed ? 1 : 0);
})();
