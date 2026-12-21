const axios = require('axios');
const fs = require('fs');

const CONFIG = {
    // selectedDate is added per run (current month), see searchPageUrl()
    searchPageBase: 'https://www.emperordivers.com/search/?destination=6004&type=liveaboard&end-month-date=1',
    ajaxUrl: 'https://www.emperordivers.com/wp-admin/admin-ajax.php',
    output_file: './data/emperor-data.json',
    delayBetweenRequests: 2000,
    markup: 0.15,
    currency: process.env.RECONOCIDO_CURRENCY || 'EUR',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
};

const DESTINATIONS = {
    egypt:   { key: '6004', label: 'Egypt / Red Sea' },
    maldives:{ key: '6001', label: 'Maldives' },
    indonesia:{ key: '6049', label: 'Indonesia' },
    solomon: { key: '7582', label: 'Solomon Islands' },
};

const CURRENCY_SYMBOLS = { USD: '$', EUR: '€', GBP: '£' };
// Values of the site's own currency radio buttons (input[name=ed_currency])
const CURRENCY_IDS     = { GBP: '1', USD: '2', EUR: '3' };
const currencySymbol = () => CURRENCY_SYMBOLS[CONFIG.currency] || `${CONFIG.currency} `;

const ROW_RE = /<tr\s+class="boats-package"[^>]*>[\s\S]*?<\/tr>/g;

const cookieJar = {};
function applyCookies(setCookieHeaders) {
    if (!setCookieHeaders) return;
    (Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders]).forEach(line => {
        const [pair] = line.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) cookieJar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    });
}
function cookieHeader() {
    return Object.entries(cookieJar).map(([k, v]) => `${k}=${v}`).join('; ');
}
async function req(method, url, data) {
    const opts = {
        method, url,
        headers: {
            'User-Agent': CONFIG.userAgent,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            ...(Object.keys(cookieJar).length ? { Cookie: cookieHeader() } : {}),
        },
        timeout: 30000,
        validateStatus: () => true,
    };
    if (data) {
        opts.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        opts.data = new URLSearchParams(data).toString();
    }
    const res = await axios.request(opts);
    applyCookies(res.headers['set-cookie']);
    return res;
}

function searchPageUrl() {
    const now = new Date();
    return `${CONFIG.searchPageBase}&selectedDate=${now.getFullYear()}-${now.getMonth() + 1}-01`;
}

function extractNonce(html, action) {
    const m = html.match(new RegExp(`action:\\s*'${action}'[\\s\\S]*?nonce:\\s*"([^"]+)"`));
    return m ? m[1] : null;
}

// The currency the search page shows in its switcher, e.g. "USD" from <span>USD,$</span>
function pageCurrency(html) {
    const m = html.match(/currency-selected">\s*<span>([A-Z]{3}),/);
    return m ? m[1] : null;
}

async function loadSearchPage() {
    const res = await req('GET', searchPageUrl());
    if (res.status !== 200) throw new Error(`Failed to load search page (HTTP ${res.status})`);
    return String(res.data);
}

// Opens a session on emperordivers.com in CONFIG.currency and returns the nonces.
// The site keeps the currency in its PHP session: it is switched with the same
// 'currency_submit' call its own currency buttons make (cookies alone do nothing).
async function openSession() {
    let html = await loadSearchPage();
    if (pageCurrency(html) !== CONFIG.currency) {
        const currencyId = CURRENCY_IDS[CONFIG.currency];
        const nonce = extractNonce(html, 'currency_submit');
        if (!currencyId) throw new Error(`Currency ${CONFIG.currency} is not offered by emperordivers.com`);
        if (!nonce) throw new Error('Could not extract currency nonce');
        const now = new Date();
        const res = await req('POST', CONFIG.ajaxUrl, {
            action: 'currency_submit',
            currency_id: currencyId,
            checked: '0',
            current_date: `${now.getFullYear()}-${now.getMonth() + 1}-01`,
            data_type: 'liveaboard',
            offer_pack_code: '',
            itinerary: '',
            nonce,
        });
        if (res.status !== 200) throw new Error(`Currency switch failed (HTTP ${res.status})`);
        html = await loadSearchPage();
        const shown = pageCurrency(html);
        if (shown !== CONFIG.currency) {
            throw new Error(`Site still shows ${shown || 'an unknown currency'} after switching to ${CONFIG.currency}`);
        }
    }
    const searchNonce = extractNonce(html, 'initial_search_submit');
    if (!searchNonce) throw new Error('Could not extract search nonce');
    return { searchNonce, pricesNonce: extractNonce(html, 'load_prices') };
}

function generateMonths() {
    const months = [];
    const now = new Date();
    const end = new Date(now.getFullYear() + 2, now.getMonth(), 1);
    let cur = new Date(now.getFullYear(), now.getMonth(), 1);
    while (cur <= end) {
        months.push({ month: cur.getMonth() + 1, year: cur.getFullYear() });
        cur.setMonth(cur.getMonth() + 1);
    }
    return months;
}

function rowsOf(html) {
    return html.match(ROW_RE) || [];
}

function parseTripsFromHtml(html, destination) {
    const trips = [];
    for (const row of rowsOf(html)) {
        const attrs = row.match(/<tr[^>]*>/)[0];

        const packId    = (attrs.match(/pack-id="([^"]+)"/) || [])[1] || '';
        const seatsLeft = parseInt((attrs.match(/data-total-seats-left="([^"]+)"/) || [])[1] || '0', 10);

        const dateMatch = row.match(/boats-package-date[^>]*>([^<]+)</);
        const dateStr = dateMatch ? dateMatch[1].trim() : '';

        // Use pack-name attr (e.g. "Emperor Elite I South & St. Johns")
        const packNameMatch = row.match(/pack-name="([^"]+)"/);
        const rawName = packNameMatch ? packNameMatch[1] : '';

        // Use itinerary-name attr for the route (e.g. "South & St Johns")
        const itineraryMatch = row.match(/itinerary-name="([^"]+)"/);
        const route = itineraryMatch ? itineraryMatch[1] : '';

        // Derive boat name: split on " | " or " I " (roman numeral separator used by Egypt boats)
        let boatName = rawName;
        const sepMatch = rawName.match(/^(.+?)\s+[|I]\s+(.+)$/);
        if (sepMatch) {
            boatName = sepMatch[1].trim();
        }

        const nightsMatch = row.match(/No of nights:\s*(\d+)/i);
        const nights = nightsMatch ? parseInt(nightsMatch[1], 10) : 0;

        const priceMatch = row.match(/data-original-price="([^"]+)"/);
        const price = priceMatch ? parseFloat(priceMatch[1]) : 0;
        // Currency the site used for this row; checked against CONFIG.currency
        const rowSymbol = (row.match(/data-currency-symbol="([^"]*)"/) || [])[1] || '';

        const hasBookBtn = /boat-book-btn[^>]*>SELECT A CABIN/i.test(row);
        const isEmailOnly = /send-email-package/i.test(row);

        let availability = 'available';
        if (isEmailOnly) availability = 'email only';
        else if (seatsLeft <= 3) availability = `only ${seatsLeft} spaces left`;

        let formattedDate = dateStr;
        const dateParts = dateStr.match(/(\d{2})-(\d{2})-(\d{4})/);
        if (dateParts) {
            const [, dd, mm, yyyy] = dateParts;
            const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            formattedDate = `${parseInt(dd, 10)} ${monthNames[parseInt(mm, 10) - 1]} ${yyyy}`;
        }

        const sym = currencySymbol();
        const yourPrice = price > 0 ? (price * (1 + CONFIG.markup)).toFixed(2) : '';

        trips.push({
            name: boatName,
            route,
            destination: destination.label,
            date: formattedDate,
            duration: `${nights + 1}D/${nights}N`,
            currency: CONFIG.currency,
            price: price > 0 ? `${sym}${price.toLocaleString('en-US')}` : '',
            originalPrice: price,
            crossedRate: '',
            yourPrice: yourPrice ? `${sym}${parseFloat(yourPrice).toLocaleString('en-US')}` : '',
            availability,
            isAvailable: hasBookBtn && seatsLeft > 0,
            spotsLeft: seatsLeft,
            discountPercentage: null,
            discountText: '',
            hasDiscount: false,
            rating: '',
            description: route,
            photo: { url: '', alt: boatName },
            source: 'emperordivers.com',
            packId,
            reconocidoAt: new Date().toISOString(),
            _rowSymbol: rowSymbol,
            _emailOnly: isEmailOnly,
        });
    }
    return trips;
}

// Dates are compared as calendar days in UTC, so the result is the same on a
// laptop in Spain and on the GitHub runner.
// Parse DD-MM-YYYY to a Date
function parseDMY(s) {
    if (!s) return null;
    const p = s.match(/(\d{2})-(\d{2})-(\d{4})/);
    return p ? new Date(Date.UTC(+p[3], +p[2] - 1, +p[1])) : null;
}
// Parse YYYY-MM-DD to a Date
function parseYMD(s) {
    if (!s) return null;
    const p = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    return p ? new Date(Date.UTC(+p[1], +p[2] - 1, +p[3])) : null;
}
// All dates between start and end as YYYY-MM-DD strings
function dateRange(startStr, endStr) {
    const s = parseYMD(startStr) || parseDMY(startStr);
    const e = parseYMD(endStr) || parseDMY(endStr);
    if (!s || !e) return [];
    const dates = [];
    for (let d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
        dates.push(d.toISOString().slice(0, 10));
    }
    return dates;
}
function todayUTC() {
    const n = new Date();
    return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}

// Applies the 'load_prices' answer the same way the site's own update_price() does:
// seats per row, then the first discount whose booking window includes today,
// whose travel window includes the departure and that no blackout date blocks.
function applyDiscounts(trips, priceData, html) {
    if (!priceData) return;

    // Seats: one value per row, in row order (the site fills its .boat-status cells this way)
    const seats = priceData.available_seats;
    if (Array.isArray(seats) && seats.length === trips.length) {
        trips.forEach((trip, i) => {
            if (trip._emailOnly) return;
            const n = parseInt(seats[i], 10);
            if (Number.isNaN(n)) return;
            trip.spotsLeft = n;
            trip.isAvailable = n > 0;
            if (n === 0) trip.availability = 'soldout';
            else if (n <= 3) trip.availability = `only ${n} spaces left`;
            else trip.availability = 'available';
        });
    }

    if (!priceData.pack_id) return;
    const today = todayUTC();

    // pack_id can be either an array ["345","344"] or a sparse object {"0":"476","1":"389","3":"328"}
    // Build a map: data-package-id → key used to index into discount arrays
    const packIdToKey = {};
    const pid = priceData.pack_id;
    if (Array.isArray(pid)) {
        pid.forEach((id, idx) => { packIdToKey[id] = idx; });
    } else {
        Object.entries(pid).forEach(([key, id]) => { packIdToKey[id] = key; });
    }

    // Per-row package-id, start and end date from the HTML (same order as trips)
    const rowMetas = rowsOf(html).map(row => ({
        pkgId: (row.match(/data-package-id="(\d+)"/) || [])[1],
        rawDate: ((row.match(/boats-package-date[^>]*>([^<]+)</) || [])[1] || '').trim(),
        endDate: ((row.match(/hidden_end_date[^>]*>([^<]+)</) || [])[1] || '').trim(),
    }));

    trips.forEach((trip, rowIdx) => {
        const meta = rowMetas[rowIdx];
        if (!meta || !meta.pkgId || !(trip.originalPrice > 0)) return;

        const pKey = packIdToKey[meta.pkgId];
        if (pKey === undefined) return;

        const numDiscounts = parseInt((priceData.count_discounts || {})[pKey] || 0, 10);
        const tripDate = parseDMY(meta.rawDate);
        if (!tripDate) return;

        const tripDates = dateRange(
            meta.rawDate.replace(/(\d{2})-(\d{2})-(\d{4})/, '$3-$2-$1'),
            meta.endDate
        );

        for (let i = 0; i <= numDiscounts; i++) {
            const pct = parseFloat(priceData.discount_percent?.[pKey]?.[i] || 0);
            const val = parseFloat(priceData.discount_val?.[pKey]?.[i] || 0);
            if (!pct && !val) continue;

            const bookStart = parseDMY(priceData.bookstartDate?.[pKey]?.[i]);
            const bookEnd   = parseDMY(priceData.bookendDate?.[pKey]?.[i]);
            const travStart = parseYMD(priceData.travelstartDate?.[pKey]?.[i]);
            const travEnd   = parseYMD(priceData.travelendDate?.[pKey]?.[i]);

            if (!bookStart || !bookEnd || !travStart || !travEnd) continue;
            if (today < bookStart || today > bookEnd) continue;
            if (tripDate < travStart || tripDate > travEnd) continue;

            // Check blackout dates
            const blackFroms = priceData.blackfromDate?.[pKey]?.[i] || [];
            const blackEnds  = priceData.blackendDate?.[pKey]?.[i] || [];
            let blacked = false;
            for (let b = 0; b < blackFroms.length; b++) {
                if (!blackFroms[b]) continue;
                const blackDates = dateRange(blackFroms[b], blackEnds[b]);
                if (tripDates.some(d => blackDates.includes(d))) { blacked = true; break; }
            }
            if (blacked) continue;

            // Apply discount
            const original = trip.originalPrice;
            let discounted;
            if (pct) {
                discounted = original - (pct / 100) * original;
            } else {
                const rate = parseFloat(priceData.exchange_currency_rate || 1);
                discounted = original - (val * rate);
            }
            discounted = Math.round(discounted * 100) / 100;
            if (!(discounted > 0 && discounted < original)) continue;

            const sym = currencySymbol();
            trip.discountPercentage = Math.round(((original - discounted) / original) * 100);
            // Same convention as la-reconocedor.js: crossedRate = price before the offer,
            // yourPrice = crossedRate when there is an offer.
            trip.crossedRate = trip.price;
            trip.yourPrice = trip.price;
            trip.price = `${sym}${discounted.toLocaleString('en-US')}`;
            trip.originalPrice = discounted;
            trip.hasDiscount = true;
            trip.discountText = `${trip.discountPercentage}% off`;
            break; // first matching discount wins, as on the site
        }
    });
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function withRetry(fn, label, retries = 3) {
    for (let i = 1; i <= retries; i++) {
        try {
            return await fn();
        } catch (err) {
            console.warn(`${label} attempt ${i}/${retries} failed: ${err.message}`);
            if (i === retries) throw err;
            await delay(5000 * i);
        }
    }
}

// One destination + month: rows from 'initial_search_submit', then seats and
// offers from 'load_prices'. Throws when the site answers in another currency.
async function fetchMonth(session, dest, month, year) {
    const selectedDate = `${year}-${month}-01`;
    const res = await req('POST', CONFIG.ajaxUrl, {
        action: 'initial_search_submit',
        destination_key: dest.key,
        selectedDate,
        type: 'liveaboard',
        month_no: String(month),
        year: String(year),
        current_date: selectedDate,
        checked: '0',
        no_days: '0',
        course_id: '0',
        offer_pack_code: '',
        itinerary: '',
        exact_from_date: '1',
        nonce: session.searchNonce,
    });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    const html = (data && data.html) || '';
    const trips = parseTripsFromHtml(html, dest);

    const wrong = trips.find(t => t._rowSymbol && t._rowSymbol !== currencySymbol());
    if (wrong) {
        const err = new Error(`Site answered in "${wrong._rowSymbol}" instead of ${CONFIG.currency}`);
        err.fatal = true;
        throw err;
    }

    if (trips.length > 0 && session.pricesNonce) {
        try {
            const rows = rowsOf(html);
            const params = { action: 'load_prices', nonce: session.pricesNonce };
            rows.forEach((row, j) => {
                params[`package_ids[${j}]`] = (row.match(/data-package-id="(\d+)"/) || [])[1] || '';
                params[`departure_dates[${j}]`] = ((row.match(/boats-package-date[^>]*>([^<]+)</) || [])[1] || '').trim();
                params[`package_codes[${j}]`] = (row.match(/package_id="?(\w+)/) || [])[1] || '';
            });
            const pRes = await req('POST', CONFIG.ajaxUrl, params);
            if (pRes.status === 200) {
                const priceData = typeof pRes.data === 'string' ? JSON.parse(pRes.data) : pRes.data;
                applyDiscounts(trips, priceData, html);
            } else {
                console.warn(`    load_prices HTTP ${pRes.status} (trips kept without offers)`);
            }
        } catch (priceErr) {
            console.warn(`    Price fetch failed: ${priceErr.message} (trips kept without offers)`);
        }
    }

    // Sold-out departures are left out, as in la-reconocedor.js
    return trips
        .filter(t => t.availability !== 'soldout')
        .map(({ _rowSymbol, _emailOnly, ...t }) => t);
}

async function reconoceEmperor() {
    console.log('Starting Emperor Divers reconoce...');

    let session;
    try {
        session = await withRetry(openSession, 'Session');
        console.log(`Session open in ${CONFIG.currency} (offers: ${session.pricesNonce ? 'yes' : 'no'})`);
    } catch (err) {
        console.error(`FATAL: Could not open a session in ${CONFIG.currency}: ${err.message}`);
        console.error('Emperor scraper aborted — keeping existing data file intact.');
        process.exitCode = 1;
        return;
    }

    const months = generateMonths();
    const allTrips = [];
    let successCount = 0;
    const MAX_CONSECUTIVE_ERRORS = 10;

    for (const [destName, dest] of Object.entries(DESTINATIONS)) {
        console.log(`\nReconociendo ${dest.label}...`);
        let consecutiveErrors = 0;

        for (const { month, year } of months) {
            try {
                const trips = await fetchMonth(session, dest, month, year);
                consecutiveErrors = 0;
                if (trips.length > 0) {
                    const discounted = trips.filter(t => t.hasDiscount).length;
                    const label = discounted ? ` (${discounted} with offer)` : '';
                    console.log(`  ${month}/${year}: ${trips.length} trips${label}`);
                    allTrips.push(...trips);
                    successCount++;
                }
            } catch (err) {
                if (err.fatal) {
                    console.error(`FATAL: ${err.message} — keeping existing data file intact.`);
                    process.exitCode = 1;
                    return;
                }
                console.error(`  Error ${destName} ${month}/${year}: ${err.message}`);
                consecutiveErrors++;
            }

            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
                console.warn(`  ${MAX_CONSECUTIVE_ERRORS} consecutive errors for ${dest.label} — skipping remaining months`);
                break;
            }

            await delay(CONFIG.delayBetweenRequests);
        }
    }

    // Deduplicate by packId
    const seen = new Set();
    const uniqueTrips = allTrips.filter(t => {
        if (seen.has(t.packId)) return false;
        seen.add(t.packId);
        return true;
    });

    const withOffer = uniqueTrips.filter(t => t.hasDiscount).length;
    console.log(`\nEmperor reconocido complete: ${uniqueTrips.length} unique trips (${withOffer} with offer) from ${successCount} successful month queries`);

    if (uniqueTrips.length === 0) {
        console.warn('No trips scraped — keeping existing data file intact to avoid overwriting good data with empty.');
        process.exitCode = 1;
        return;
    }

    if (!fs.existsSync('./data')) fs.mkdirSync('./data');

    const output = {
        lastUpdated: new Date().toISOString(),
        totalTrips: uniqueTrips.length,
        source: 'emperordivers.com',
        currency: CONFIG.currency,
        destinations: Object.values(DESTINATIONS).map(d => d.label),
        trips: uniqueTrips,
    };

    fs.writeFileSync(CONFIG.output_file, JSON.stringify(output, null, 2));
    console.log(`Data saved to ${CONFIG.output_file}`);
    return output;
}

if (require.main === module) {
    reconoceEmperor()
        .then(() => { console.log('Emperor reconoce completed'); process.exit(process.exitCode || 0); })
        .catch(err => { console.error('Emperor reconoce failed:', err); process.exit(1); });
}

module.exports = { reconoceEmperor, openSession, fetchMonth, generateMonths, DESTINATIONS, CONFIG };
