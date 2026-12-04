'use strict';
// Production gate: every tariff change is made through the administration API,
// without touching code, and must reach each billing flow.

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { before, after, test } = require('node:test');

test('no session price is written into the billing, synchronisation or invoice code', () => {
    const files = [
        'services/tariffService.js', 'services/tariffImpact.js', 'services/billingAmounts.js',
        'services/billingSessions.js', 'services/calendarService.js', 'services/sessionSyncService.js',
        'controllers/billingController.js', 'controllers/syncController.js', 'controllers/pricingController.js',
        'models/pricingQueries.js', '../client/src/utils/invoiceAmounts.js',
        '../client/src/utils/invoicePdfGenerator.js', '../client/src/components/BillingTab.js'
    ];
    const amount = /(price|precio|tarifa|amount|importe)\w*\s*(=|:|\|\||\?\?)\s*['"]?[1-9]\d(\.\d+)?\b|\b(55|65|70|80|85)(\.00)?\b\s*€/i;
    for (const file of files) {
        const offending = readFileSync(`${__dirname}/${file}`, 'utf8').split('\n').filter(line => amount.test(line));
        assert.deepEqual(offending, [], file);
    }
});

if (!process.env.BILLING_UI_DATABASE_URL) {
    test('Tariff acceptance requires the isolated PostgreSQL fixture', { skip: true }, () => {});
} else {
    const env = require('./test-fixtures/synthetic-app');
    const { ADMIN, THERAPIST, PASSWORD, dates, events } = env;
    let server;
    let base;
    let adminToken;
    let therapistToken;

    async function call(method, url, { token = adminToken, body } = {}) {
        const response = await fetch(`${base}${url}`, {
            method,
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: body && JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    }

    async function ok(method, url, options) {
        const result = await call(method, url, options);
        assert.equal(result.status, 200, `${method} ${url}: ${JSON.stringify(result.body)}`);
        return result.body;
    }

    const login = async email => (await ok('POST', '/api/auth/login', { token: null, body: { email, password: PASSWORD } })).token;

    async function sessionPrices() {
        const { sessions } = await ok('GET',
            `/api/admin/billing/global?startDate=${dates.invoiced}&endDate=${env.addDays(100)}`);
        return Object.fromEntries(sessions.map(session => [session.id, session.price]));
    }

    const tariffs = async () => ok('GET', '/api/pricing/admin');
    const individual = async () => (await tariffs()).find(item => item.session_type_name === 'individual' && item.duration === 60);
    const fallback = async () => (await tariffs()).find(item => item.session_type_name === 'unlabelled');

    const initial = {
        'invoiced-60': 55, 'november-60': 55, 'today-60': 60, 'today-90': 80, 'between-60': 60,
        'between-90': 80, 'later-60': 60, 'later-90': 80, 'custom-60': 48, 'paid-60': 60, 'quarter-75': null
    };
    let invoiceBefore;

    before(async () => {
        await env.resetDatabase();
        server = env.createApp().listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
        adminToken = await login(ADMIN.email);
        therapistToken = await login(THERAPIST.email);

        const asTherapist = { token: therapistToken };
        await ok('POST', '/api/admin/billing/sessions/custom-60/price', { ...asTherapist, body: { modifiedPrice: 48 } });
        for (const id of ['paid-60', 'invoiced-60']) {
            await ok('POST', `/api/admin/billing/sessions/${id}/payment`, { ...asTherapist, body: { paymentType: 'cash' } });
        }
        await ok('POST', '/api/admin/billing/submit-invoice', {
            ...asTherapist,
            body: { year: 2026, month: 9, center_percentage: 40, irpf_percentage: 15, vatTreatment: 'EXEMPT' }
        });
        invoiceBefore = (await ok('GET', `/api/admin/billing/invoice-details?therapistId=${THERAPIST.therapistId}&year=2026&month=9`)).snapshot;
    });

    after(async () => {
        server?.close();
        await env.db.pool.end();
    });

    test('initial prices come from the configurable catalog', async () => {
        assert.deepEqual(await sessionPrices(), initial);
    });

    test('future changes of the individual and fallback tariffs apply from their own dates', async () => {
        const one = await individual();
        const two = await fallback();
        await ok('PUT', `/api/pricing/${one.id}`, { body: { price: 65, effective_from: dates.individualChange } });
        await ok('PUT', `/api/pricing/${two.id}`, { body: { price: 85, effective_from: dates.fallbackChange } });

        assert.deepEqual(await sessionPrices(), {
            ...initial, 'between-90': 85, 'later-90': 85, 'later-60': 65
        });

        const publicList = await ok('GET', '/api/pricing', { token: null });
        assert.equal(publicList.find(item => item.id === one.id).price, '60.00');
        assert.equal(publicList.some(item => item.id === two.id), false);
        assert.equal((await call('GET', `/api/pricing/${two.id}`, { token: null })).status, 404);

        const month = dates.individualChange.slice(0, 7);
        const later = events.find(item => item.id === 'later-60').start.dateTime.slice(0, 7);
        const [year, number] = later.split('-').map(Number);
        const draft = await ok('GET', `/api/admin/billing/monthly-sessions?year=${year}&month=${number - 1}`,
            { token: therapistToken });
        assert.equal(draft.sessions.find(session => session.id === 'later-60').price, 65, month);

        await ok('POST', '/api/admin/sync/range', {
            body: { startDate: dates.invoiced, endDate: env.addDays(100) }
        });
        const synced = await env.db.pool.query("SELECT price FROM sessions WHERE google_event_id = 'later-90'");
        assert.equal(synced.rows[0].price, '85.00');
    });

    test('custom prices, collected amounts and issued invoices are untouched', async () => {
        const prices = await sessionPrices();
        assert.equal(prices['custom-60'], 48);
        assert.equal(prices['paid-60'], 60);
        const payment = await env.db.pool.query("SELECT amount FROM session_payments WHERE event_id = 'paid-60'");
        assert.equal(payment.rows[0].amount, '60.00');
        const issued = await ok('GET', `/api/admin/billing/invoice-details?therapistId=${THERAPIST.therapistId}&year=2026&month=9`);
        assert.deepEqual(issued.snapshot, invoiceBefore);
    });

    test('a retroactive change is saved only after reviewing its current impact', async () => {
        const one = await individual();
        const body = { price: 62, effective_from: dates.november };
        const blocked = await call('PUT', `/api/pricing/${one.id}`, { body });
        assert.equal(blocked.status, 409);
        assert.equal(blocked.body.impact.invoicedCount, 0);
        assert.deepEqual(blocked.body.impact.changed.map(session => [session.id, session.oldPrice, session.newPrice]),
            [['november-60', 55, 62]]);
        assert.equal((await sessionPrices())['november-60'], 55);

        const wide = await ok('POST', '/api/pricing/preview', {
            body: { type: 'update', id: one.id, data: { price: 62, effective_from: '2026-10-01' } }
        });
        assert.equal(wide.invoicedCount, 1);
        assert.equal(wide.changed.some(session => ['invoiced-60', 'paid-60', 'custom-60'].includes(session.id)), false);

        const stale = await call('PUT', `/api/pricing/${one.id}`, {
            body: { ...body, price: 63, impact_token: blocked.body.impact.token }
        });
        assert.equal(stale.status, 409);

        await ok('PUT', `/api/pricing/${one.id}`, { body: { ...body, impact_token: blocked.body.impact.token } });
        const prices = await sessionPrices();
        assert.equal(prices['november-60'], 62);
        assert.equal(prices['invoiced-60'], 55);
    });

    test('assignment rules and new internal tariffs need no code', async () => {
        const created = await ok('POST', '/api/pricing', {
            body: { new_service_name: 'Respaldo 75', name: 'Respaldo 75', price: 72, duration: 75, is_public: false }
        });
        await ok('PUT', '/api/pricing/rules', {
            body: { duration: 75, pricing_id: created.id, effective_from: dates.today }
        });
        assert.equal((await sessionPrices())['quarter-75'], 72);
        assert.equal((await ok('GET', '/api/pricing', { token: null })).some(item => item.id === created.id), false);

        const wrong = await call('PUT', '/api/pricing/rules', {
            body: { duration: 60, pricing_id: created.id, effective_from: dates.today }
        });
        assert.equal(wrong.status, 400);

        await ok('PUT', '/api/pricing/rules', { body: { duration: 75, pricing_id: null, effective_from: dates.today } });
        assert.equal((await sessionPrices())['quarter-75'], null);
    });

    test('a 120 minute session stays visible for review until a rule is approved', async () => {
        const day = env.addDays(78);
        events.push(env.event('long-120', day, 120));
        const range = `startDate=${day}&endDate=${day}`;
        const find = async () => (await ok('GET', `/api/admin/billing/global?${range}`))
            .sessions.find(session => session.id === 'long-120');

        assert.equal((await find()).price, null);
        const [year, number] = day.split('-').map(Number);
        const draft = await ok('GET', `/api/admin/billing/monthly-sessions?year=${year}&month=${number - 1}`,
            { token: therapistToken });
        assert.equal(draft.sessions.find(session => session.id === 'long-120').price, null);
        assert.ok(draft.unresolvedCount >= 1);
        const refused = await call('POST', '/api/admin/billing/submit-invoice', {
            token: therapistToken,
            body: { year, month: number - 1, center_percentage: 40, irpf_percentage: 15, vatTreatment: 'EXEMPT' }
        });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));

        const created = await ok('POST', '/api/pricing', {
            body: { new_service_name: 'Respaldo 120', name: 'Respaldo 120', price: 111, duration: 120, is_public: false }
        });
        await ok('PUT', '/api/pricing/rules', {
            body: { duration: 120, pricing_id: created.id, effective_from: dates.today }
        });
        assert.equal((await find()).price, 111);

        await ok('PUT', '/api/pricing/rules', { body: { duration: 120, pricing_id: null, effective_from: dates.today } });
        assert.equal((await find()).price, null);
        events.pop();
    });

    test('recorded ownership keeps a session with its collaborator; ambiguity is left for review', async () => {
        const day = env.addDays(80);
        const untagged = (id, title) => ({ ...env.event(id, day, 60), summary: title });
        const added = [
            untagged('paid-owner', 'Caso sintético /otra/'),
            untagged('issued-owner', 'Caso sintético sin etiqueta'),
            untagged('disputed', 'Caso sintético /otra/'),
            untagged('orphan', 'Caso sintético /otra/')
        ];
        events.push(...added);
        const { pool } = env.db;
        await pool.query("INSERT INTO therapists (id, full_name, calendar_alias) VALUES (902, 'Persona Distinta', 'zz902')");
        await pool.query(
            `INSERT INTO session_payments (event_id, therapist_id, payment_type, session_date)
             VALUES ('paid-owner', $1, 'cash', $2), ('disputed', $1, 'cash', $2)`,
            [THERAPIST.therapistId, day]);
        await pool.query(
            `INSERT INTO invoice_submissions (therapist_id, month, year, invoice_snapshot)
             VALUES ($1, 0, 2020, $2), (902, 1, 2020, $3)`,
            [THERAPIST.therapistId, JSON.stringify({ sessions: [{ id: 'issued-owner' }] }),
                JSON.stringify({ sessions: [{ id: 'disputed' }] })]);

        const url = `/api/admin/billing/global?startDate=${day}&endDate=${day}`;
        const admin = await ok('GET', url);
        assert.deepEqual(admin.sessions.map(session => [session.id, session.therapistId]).sort(),
            [['issued-owner', THERAPIST.therapistId], ['paid-owner', THERAPIST.therapistId]]);
        assert.deepEqual(admin.unassigned.map(session => session.id).sort(), ['disputed', 'orphan']);

        const own = await ok('GET', url, { token: therapistToken });
        assert.deepEqual(own.sessions.map(session => session.id).sort(), ['issued-owner', 'paid-owner']);
        assert.deepEqual(own.unassigned, []);

        await ok('POST', '/api/admin/sync/range', { body: { startDate: day, endDate: env.addDays(1, day) } });
        const stored = await pool.query(
            "SELECT therapist_id FROM sessions WHERE google_event_id = 'paid-owner'");
        assert.equal(stored.rows[0].therapist_id, THERAPIST.therapistId);

        events.splice(-added.length);
        await pool.query("DELETE FROM invoice_submissions WHERE year = 2020");
        await pool.query("DELETE FROM session_payments WHERE event_id IN ('paid-owner', 'disputed')");
    });

    test('history records previous and new amounts, effective date and administrator', async () => {
        const history = await ok('GET', '/api/pricing/history');
        const change = history.find(item => item.kind === 'rate' && item.effective_from === dates.fallbackChange);
        assert.equal(change.previous_value.price, 80);
        assert.equal(change.new_value.price, 85);
        assert.equal(change.changed_by_name, ADMIN.username);
        assert.ok(history.some(item => item.kind === 'rule' && item.rule_duration === 75));
    });

    test('therapists cannot read or change tariffs configuration', async () => {
        for (const [method, url] of [['GET', '/api/pricing/rules'], ['GET', '/api/pricing/history'],
            ['POST', '/api/pricing/preview'], ['PUT', '/api/pricing/rules']]) {
            assert.equal((await call(method, url, { token: therapistToken, body: method === 'GET' ? undefined : {} })).status, 403);
        }
    });

    test('initial values can be restored from administration', async () => {
        const one = await individual();
        const two = await fallback();
        await ok('PUT', `/api/pricing/${one.id}`, { body: { price: 60, effective_from: dates.individualChange } });
        await ok('PUT', `/api/pricing/${two.id}`, { body: { price: 80, effective_from: dates.fallbackChange } });
        const body = { price: 55, effective_from: dates.november };
        const blocked = await call('PUT', `/api/pricing/${one.id}`, { body });
        await ok('PUT', `/api/pricing/${one.id}`, { body: { ...body, impact_token: blocked.body.impact.token } });
        const restored = await sessionPrices();
        // The 55 € restored in November still gives way to the December version.
        assert.deepEqual(restored, initial);
    });
}
