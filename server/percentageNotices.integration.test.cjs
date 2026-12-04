'use strict';
// Production gate: collaborators keep choosing their percentage freely; the server
// computes every amount and warns the administrators when it is not the usual one.

const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');

if (!process.env.BILLING_UI_DATABASE_URL) {
    test('Percentage warnings require the isolated PostgreSQL fixture', { skip: true }, () => {});
} else {
    const env = require('./test-fixtures/synthetic-app');
    const { ADMIN, THERAPIST, PASSWORD } = env;
    // One 60-minute session in each month used here, all with the same tariff.
    const MONTHS = [2, 3, 4, 5, 6];
    for (const month of MONTHS) env.events.push(env.event(`pct-${month}`, `2026-0${month + 1}-10`, 60));

    let server;
    let base;
    let admin;
    let therapist;

    async function call(method, url, { token = admin, body } = {}) {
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

    const rows = async (sql, params) => (await env.db.pool.query(sql, params)).rows;
    const warnings = () => rows('SELECT * FROM notifications WHERE invoice_id IS NOT NULL ORDER BY id');
    const notices = () => rows('SELECT * FROM invoice_percentage_notices ORDER BY invoice_id');
    const invoices = () => rows('SELECT * FROM invoice_submissions ORDER BY id');
    const pay = month => ok('POST', `/api/admin/billing/sessions/pct-${month}/payment`,
        { token: therapist, body: { paymentType: 'cash' } });
    const submit = (month, centerPercentage, extra = {}) => call('POST', '/api/admin/billing/submit-invoice', {
        token: therapist,
        body: { year: 2026, month, center_percentage: centerPercentage, irpf_percentage: 15, vatTreatment: 'EXEMPT', ...extra }
    });
    const list = async month => (await ok('GET', `/api/admin/billing/invoice-submissions?year=2026&month=${month}`)).submissions;

    before(async () => {
        await env.resetDatabase();
        server = env.createApp().listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
        const login = async email => (await ok('POST', '/api/auth/login', { token: null, body: { email, password: PASSWORD } })).token;
        admin = await login(ADMIN.email);
        therapist = await login(THERAPIST.email);
        for (const month of MONTHS) await pay(month);
    });

    after(async () => {
        server?.close();
        await env.db.pool.end();
    });

    test('the initial percentage without earlier invoices leaves no warning', async () => {
        assert.equal((await submit(2, 40)).status, 200);
        assert.deepEqual(await warnings(), []);
        assert.deepEqual(await notices(), []);
    });

    test('percentages outside 0-100 are refused and client amounts are never trusted', async () => {
        for (const value of [-1, 101, 40.5, 'x', '', null]) {
            assert.equal((await submit(3, value)).status, 400, String(value));
        }
        assert.equal((await submit(3, 35, { expected_subtotal: 1 })).status, 409);
        assert.equal((await invoices()).length, 1);
        assert.deepEqual(await warnings(), []);
    });

    test('a different percentage warns the administrators once, with the economic difference', async () => {
        const result = await submit(3, 35, {
            subtotal: 9999, center_amount: 0, total_amount: 9999, baseDisponible: 9999, therapist_percentage: 99
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.deepEqual(
            [result.body.financial.subtotal, result.body.financial.centerAmount, result.body.financial.baseDisponible,
                result.body.financial.totalAmount],
            [55, 19.25, 35.75, 30.39]
        );

        const [notice] = await notices();
        assert.deepEqual(
            [Number(notice.usual_therapist_percentage), notice.usual_source, Number(notice.new_therapist_percentage),
                Number(notice.usual_center_amount), Number(notice.new_center_amount), Number(notice.center_difference),
                notice.differs_from_usual, notice.month, notice.year, notice.submitted_by],
            [60, 'initial', 65, 22, 19.25, -2.75, true, 3, 2026, THERAPIST.id]
        );

        const sent = await warnings();
        assert.deepEqual(sent.map(item => [item.user_id, item.invoice_id]), [[ADMIN.id, notice.invoice_id]]);
        assert.match(sent[0].message, /Colaboración Sintética, abril 2026: referencia inicial 60 % → nuevo 65 %/);
        assert.match(sent[0].message, /2,75 € menos \(19,25 € en lugar de 22,00 €\)/);

        const bell = (await ok('GET', '/api/admin/notifications')).find(item => item.invoice_id);
        assert.deepEqual([bell.invoice_month, bell.invoice_year], [3, 2026]);
        assert.equal((await ok('GET', '/api/admin/notifications', { token: therapist })).some(item => item.invoice_id), false);
    });

    test('consulting, reloading or resubmitting does not duplicate the warning', async () => {
        for (let round = 0; round < 3; round++) {
            await ok('GET', '/api/admin/billing/invoice-status?year=2026&month=3', { token: therapist });
            await ok('GET', '/api/admin/billing/monthly-sessions?year=2026&month=3', { token: therapist });
            await list(3);
            await ok('GET', '/api/admin/notifications');
        }
        assert.equal((await submit(3, 35)).status, 409);
        assert.equal((await warnings()).length, 1);
        assert.equal((await notices()).length, 1);

        const [listed] = await list(3);
        assert.deepEqual(
            [Number(listed.percentage_notice.usualTherapistPercentage), Number(listed.percentage_notice.newTherapistPercentage),
                Number(listed.percentage_notice.centerDifference)],
            [60, 65, -2.75]
        );
    });

    test('the latest validated invoice sets the usual percentage', async () => {
        await ok('POST', '/api/admin/billing/validate-invoice',
            { body: { therapistId: THERAPIST.therapistId, month: 3, year: 2026, validated: true, paymentDate: '2026-05-01' } });
        const issued = await invoices();

        assert.equal((await submit(4, 35)).status, 200);
        assert.equal((await warnings()).length, 1, 'the usual 65 % no longer warns');
        const usual = (await notices()).at(-1);
        assert.deepEqual([usual.differs_from_usual, usual.usual_source, Number(usual.new_therapist_percentage)],
            [false, 'validated_invoice', 65], 'the change against the initial 60 % is still traced');
        assert.equal((await list(4))[0].percentage_notice, null);

        assert.equal((await submit(5, 40)).status, 200);
        const back = (await notices()).at(-1);
        assert.deepEqual([Number(back.usual_therapist_percentage), Number(back.new_therapist_percentage),
            Number(back.center_difference)], [65, 60, 2.75]);
        assert.match((await warnings()).at(-1).message, /habitual 65 % → nuevo 60 % .* 2,75 € más/);

        assert.deepEqual((await invoices()).slice(0, issued.length), issued, 'issued invoices never change');
    });

    test('any percentage stays free, a returned invoice keeps its trace and a new one warns again', async () => {
        assert.equal((await submit(6, 0)).status, 200);
        const [invoice] = await list(6);
        await ok('POST', '/api/admin/billing/revoke-invoice', { body: { id: invoice.id } });

        const trace = (await notices()).find(item => item.invoice_id === invoice.id);
        assert.ok(trace.revoked_at);
        assert.equal(trace.revoked_by, ADMIN.id);
        assert.equal((await warnings()).find(item => item.invoice_id === invoice.id).is_read, true);

        const count = (await warnings()).length;
        const again = await submit(6, 100, { irpf_percentage: 0 });
        assert.equal(again.status, 200);
        assert.deepEqual([again.body.financial.centerAmount, again.body.financial.totalAmount], [55, 0]);
        const latest = (await warnings()).slice(count);
        assert.deepEqual(latest.map(item => item.is_read), [false]);
        assert.match(latest[0].message, /habitual 65 % → nuevo 0 %/);
    });

    test('a price change by the administrator still reaches the collaborator', async () => {
        const before = (await ok('GET', '/api/admin/notifications', { token: therapist })).length;
        await ok('POST', '/api/admin/billing/sessions/today-60/price',
            { body: { modifiedPrice: 50, targetTherapistId: THERAPIST.therapistId } });
        assert.equal((await ok('GET', '/api/admin/notifications', { token: therapist })).length, before + 1);
    });
}
