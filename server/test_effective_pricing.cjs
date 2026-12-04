const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { resolveTariff, getMadridDayStart, isCalendarDate } = require('./services/tariffService');
const calendar = require('./services/calendarService');

const tariff = (pricing_id, service_type, duration, effective_from, price, is_active = true) => ({
    pricing_id, service_type, duration, effective_from, price, is_active, display_name: service_type
});

const rates = [
    tariff(1, 'individual', 60, '0001-01-01', '55.00'),
    tariff(1, 'individual', 60, '2026-12-01', '60.00'),
    tariff(1, 'individual', 60, '2027-01-15', '65.00'),
    tariff(2, 'couple', 60, '0001-01-01', '70.00'),
    tariff(3, 'couple', 90, '0001-01-01', '90.00'),
    tariff(4, 'emdr', 75, '0001-01-01', '70.00'),
    tariff(5, 'family', 90, '0001-01-01', '90.00'),
    tariff(6, 'group', 90, '0001-01-01', '40.00'),
    tariff(7, 'unlabelled', 90, '0001-01-01', '80.00')
];
const rules = [
    { duration: 60, effective_from: '0001-01-01', pricing_id: 1 },
    { duration: 90, effective_from: '0001-01-01', pricing_id: 7 }
];
const catalog = { rates, rules };

const calendarEvent = (id, summary, start, duration, sessionType) => ({
    id, summary, start: { dateTime: start },
    end: { dateTime: new Date(new Date(start).getTime() + duration * 60000).toISOString() },
    extendedProperties: { private: { session_type: sessionType } }
});

test('ordinary rate changes at midnight Madrid between November and December', () => {
    assert.equal(getMadridDayStart('2026-12-01').toISOString(), '2026-11-30T23:00:00.000Z');
    assert.equal(getMadridDayStart('2026-07-01').toISOString(), '2026-06-30T22:00:00.000Z');
    assert.equal(resolveTariff(rates, 'individual', 60, '2026-11-30T22:59:59Z').price, 55);
    assert.equal(resolveTariff(rates, 'individual', 60, '2026-11-30T23:00:00Z').price, 60);
    assert.equal(isCalendarDate('2026-02-29'), false);
});

test('future rates take effect on their date and retired versions do not reactivate', () => {
    assert.equal(resolveTariff(rates, 'individual', 60, '2027-01-14').price, 60);
    assert.equal(resolveTariff(rates, 'individual', 60, '2027-01-15').price, 65);
    const retired = [...rates, tariff(1, 'individual', 60, '2027-02-01', '65.00', false)];
    assert.equal(resolveTariff(retired, 'individual', 60, '2027-02-01'), null);
});

test('Calendar prices named services by duration and unnamed events by the assignment rules', () => {
    const event = (title, duration, type) => calendar.describeCalendarEvent(calendarEvent('case', title,
        '2026-12-01T10:00:00+01:00', duration, type), catalog, {});
    assert.equal(event('Caso /demo/ [servicio:pareja]', 60).price, 70);
    assert.equal(event('Caso /demo/ [servicio:pareja]', 90).price, 90);
    assert.equal(event('Familia: caso /demo/', 90).price, 90);
    assert.equal(event('Caso /demo/', 75, 'emdr').price, 70);
    assert.equal(event('Caso /demo/', 90, 'group').price, 40);
    assert.equal(event('Caso /demo/', 60).price, 60);
    assert.equal(event('Caso /demo/', 90).price, 80);
    assert.equal(event('Caso /demo/', 75).price, null);
    assert.equal(event('Caso /demo/', 75, 'pareja').price, null);
    assert.equal(event('Anulada: caso /demo/', 90, 'family').price, 0);
    assert.equal(event('Caso /demo/ [servicio:individual]', 60, 'inventado').price, null);
});

test('week selection starts at the same Madrid local time through the DST change', () => {
    const weeks = calendar.getWeeksOfMonth(2026, 9);
    assert.equal(weeks[3].start.toISOString(), '2026-10-18T22:00:00.000Z');
    assert.equal(weeks[3].end.toISOString(), '2026-10-25T22:59:59.999Z');
    assert.equal(weeks[4].start.toISOString(), '2026-10-25T23:00:00.000Z');
});

test('an explicit unknown or ambiguous therapist alias cannot fall through to a different owner', () => {
    const therapistMap = {
        demo: { id: 2 }, 'owner name': { id: 2 },
        other: { id: 3 }, ambiguous: null
    };
    assert.equal(calendar.detectTherapist('Caso /demo/', therapistMap).id, 2);
    assert.equal(calendar.detectTherapist('Caso de demo /desconocido/', therapistMap).id, null);
    assert.equal(calendar.detectTherapist('Caso de demo /ambiguous/', therapistMap).id, null);
    assert.equal(calendar.detectTherapist('Caso de demo /constructor/', therapistMap).id, null);
    assert.equal(calendar.detectTherapist('Caso demo para other', therapistMap).id, null);
    assert.equal(calendar.detectTherapist('Caso owner name con demo', therapistMap).id, 2);
    assert.equal(calendar.detectTherapist('Caso de demo', therapistMap).id, 2);
});

test('isolated PostgreSQL preserves custom Calendar sync prices and schedules public tariffs', {
    skip: !process.env.BILLING_TARIFF_TEST_DATABASE
}, async () => {
    const { Pool } = require('pg');
    const { pool } = require('./config/db');
    const connection = new URL(process.env.BILLING_TARIFF_TEST_DATABASE);
    assert.equal(connection.hostname, '127.0.0.1', 'Integration fixture must use loopback PostgreSQL');
    const schema = `tariff_test_${randomUUID().replace(/-/g, '')}`;
    const bootstrap = new Pool({ connectionString: connection.toString() });
    const originalConnector = pool.options.connectionString;
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    connection.searchParams.set('options', `-c search_path=${schema}`);
    pool.options.connectionString = connection.toString();
    try {
        await pool.query(`
            CREATE TABLE session_types (id serial PRIMARY KEY, name varchar(50) UNIQUE, display_name varchar(100));
            CREATE TABLE pricing (id serial PRIMARY KEY, session_type_id integer REFERENCES session_types,
                name varchar(150), price numeric(10,2), duration integer, description text, is_active boolean,
                created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now());
            CREATE TABLE patients (id serial PRIMARY KEY, full_name varchar(200));
            CREATE TABLE users (id serial PRIMARY KEY, username varchar(100));
            CREATE TABLE sessions (id serial PRIMARY KEY, google_event_id text UNIQUE, therapist_id integer, patient_id integer,
                title text, session_date date, start_time time, end_time time, duration_minutes integer, price numeric(10,2),
                is_billable boolean, status text, session_type varchar(50), synced_at timestamp, updated_at timestamp);
            CREATE TABLE session_payments (event_id text PRIMARY KEY, session_id integer, therapist_id integer, amount numeric(10,2), modified_price numeric(10,2));
            CREATE TABLE therapists (id integer PRIMARY KEY, full_name text, calendar_color_id text);
            CREATE TABLE invoice_submissions (therapist_id integer, invoice_snapshot jsonb);
            INSERT INTO session_types (name, display_name) VALUES ('individual', 'Individual'), ('couple', 'Pareja');
            INSERT INTO pricing (session_type_id, name, price, duration, description, is_active)
            VALUES (1, 'Tarifa individual', 60, 60, '', true), (2, 'Tarifa pareja', 70, 60, '', true);
            INSERT INTO sessions (google_event_id, price) VALUES ('legacy', 42);
            INSERT INTO session_payments (event_id, amount, modified_price) VALUES ('legacy', 41, 42);
        `);
        await pool.query(await readFile(`${__dirname}/migrations/20261203_effective_pricing.sql`, 'utf8'));

        const pricing = require('./models/pricingQueries');
        await pricing.updatePricing(1, { price: 64, effective_from: '2090-01-01' });
        assert.equal((await pricing.listPricing())[0].price, '60.00');
        assert.equal((await pricing.listPricing({ admin: true }))[0].scheduled_rates[0].price, 64);
        await assert.rejects(pricing.createPricing({ session_type: 'individual', name: 'Solapada',
            price: 57, duration: 60, effective_from: '2090-02-01' }), { status: 400 });

        const testDate = '2026-12-01T00:15:00+01:00';
        calendar.getRawEvents = async () => [calendarEvent('automatic', '/demo/ caso', testDate, 60, 'individual'),
            calendarEvent('legacy', '/demo/ caso', testDate, 60, 'individual')];
        calendar.getTherapistMap = async () => ({ demo: { id: 2 } });
        const { syncEvents } = require('./services/sessionSyncService');
        const sync = () => syncEvents(getMadridDayStart('2026-12-01'), getMadridDayStart('2026-12-02'));
        assert.equal((await sync()).errors, 0);
        const loadPrices = async () => (await pool.query('SELECT price, tariff_price, uses_tariff FROM sessions ORDER BY google_event_id')).rows;
        assert.deepEqual(await loadPrices(), [
            { price: '60.00', tariff_price: '60.00', uses_tariff: true },
            { price: '42.00', tariff_price: '60.00', uses_tariff: false }
        ]);
        await pool.query("UPDATE sessions SET price = 37 WHERE google_event_id = 'automatic'");
        await pricing.updatePricing(1, { price: 62, effective_from: '2026-12-01' });
        assert.equal((await sync()).errors, 0);
        assert.deepEqual(await loadPrices(), [
            { price: '37.00', tariff_price: '62.00', uses_tariff: false },
            { price: '42.00', tariff_price: '62.00', uses_tariff: false }
        ]);
        const { rows } = await pool.query('SELECT amount, modified_price FROM session_payments');
        assert.deepEqual(rows, [{ amount: '41.00', modified_price: '42.00' }]);
    } finally {
        pool.options.connectionString = originalConnector;
        await pool.end();
        await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`);
        await bootstrap.end();
    }
});
