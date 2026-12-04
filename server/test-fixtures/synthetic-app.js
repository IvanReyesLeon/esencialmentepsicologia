'use strict';
// Local acceptance environment: the real routes and controllers over an isolated
// PostgreSQL database and a synthetic Google Calendar. It never loads .env files.
//   node test-fixtures/synthetic-app.js      (serves http://localhost:3001)

const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_DATABASE = 'postgres://billing_qa@127.0.0.1:55439/billing_ui';
const database = new URL(process.env.BILLING_UI_DATABASE_URL || DEFAULT_DATABASE);
assert.equal(database.hostname, '127.0.0.1', 'Synthetic environment must use loopback PostgreSQL');
assert.equal(database.port, '55439');
assert.equal(database.username, 'billing_qa');
process.env.DATABASE = database.toString();
process.env.JWT_SECRET = 'synthetic-local-fixture';
delete process.env.RESEND_API_KEY;
delete process.env.GOOGLE_CREDENTIALS;

// Fixture accounts, only valid inside this local database.
const PASSWORD = 'synthetic-local-password';
const ADMIN = { id: 900, email: 'admin@example.test', username: 'qa_admin' };
const THERAPIST = { id: 901, therapistId: 900, email: 'therapist@example.test', username: 'qa_therapist' };

const { google } = require('googleapis');
const { getMadridDate, getMadridDayStart } = require('../services/tariffService');

const addDays = (days, from = getMadridDate()) => {
    const date = new Date(`${from}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
};

const event = (id, date, minutes, label = 'Caso sintético') => {
    const start = new Date(getMadridDayStart(date).getTime() + 12 * 3600000);
    return {
        id, summary: `${label} ${id} /demo/`,
        start: { dateTime: start.toISOString() },
        end: { dateTime: new Date(start.getTime() + minutes * 60000).toISOString() }
    };
};

// Dates relative to today so that "future" stays future whenever this runs.
const dates = {
    invoiced: '2026-10-15',
    november: '2026-11-20',
    today: getMadridDate(),
    fallbackChange: addDays(30),
    individualChange: addDays(60)
};
const events = [
    event('invoiced-60', dates.invoiced, 60),
    event('november-60', dates.november, 60),
    event('today-60', dates.today, 60),
    event('today-90', dates.today, 90),
    event('between-60', addDays(45), 60),
    event('between-90', addDays(45), 90),
    event('later-60', addDays(70), 60),
    event('later-90', addDays(70), 90),
    event('custom-60', addDays(72), 60),
    event('paid-60', addDays(74), 60),
    event('quarter-75', addDays(76), 75)
];

const calendarApi = {
    events: {
        list: async ({ timeMin, timeMax }) => ({
            data: {
                items: events.filter(item => item.start.dateTime >= timeMin && item.start.dateTime < timeMax)
                    .sort((a, b) => a.start.dateTime.localeCompare(b.start.dateTime))
            }
        }),
        get: async ({ eventId }) => {
            const item = events.find(candidate => candidate.id === eventId);
            if (!item) throw Object.assign(new Error('not found'), { code: 404 });
            return { data: item };
        }
    }
};
google.calendar = () => calendarApi;
google.auth.GoogleAuth.prototype.getClient = async () => ({});

const therapistQueries = require('../models/therapistQueries');
therapistQueries.getAllTherapists = async () => [{ id: THERAPIST.therapistId, full_name: 'Colaboración Sintética' }];

const db = require('../config/db');

async function resetDatabase() {
    const bcrypt = require('bcryptjs');
    await db.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    for (const file of ['billing-schema.sql', '../migrations/20261203_effective_pricing.sql',
        '../migrations/20261203_billing_price_overrides.sql',
        '../migrations/20261203_invoice_percentage_notices.sql',
        '../migrations/20261204_account_security.sql']) {
        await db.pool.query(await readFile(path.join(__dirname, file), 'utf8'));
    }
    await db.pool.query('CREATE TABLE patients (id serial PRIMARY KEY, full_name varchar(200))');
    await db.pool.query(`CREATE TABLE expenses (id serial PRIMARY KEY, date date, category varchar(50),
        description text, amount numeric(10,2), provider varchar(200), created_at timestamp DEFAULT now())`);
    await db.pool.query(`CREATE TABLE recurring_expenses (id serial PRIMARY KEY, category varchar(50),
        description text, amount numeric(10,2), provider varchar(200), active boolean DEFAULT true)`);
    await db.pool.query(
        "INSERT INTO therapists (id, full_name, calendar_alias) VALUES ($1, 'Colaboración Sintética', 'demo')",
        [THERAPIST.therapistId]
    );
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.pool.query(
        `INSERT INTO users (id, username, email, password, role, role_id, therapist_id)
         VALUES ($1, $2, $3, $7, 'admin', (SELECT id FROM roles WHERE name = 'admin'), NULL),
                ($4, $5, $6, $7, 'therapist', (SELECT id FROM roles WHERE name = 'therapist'), $8)`,
        [ADMIN.id, ADMIN.username, ADMIN.email, THERAPIST.id, THERAPIST.username, THERAPIST.email, hash,
            THERAPIST.therapistId]
    );
    // Synthetic accounts are already activated and have chosen their password.
    await db.pool.query(
        `UPDATE users SET activated_at = now(), must_change_password = false, password_changed_at = now()
         WHERE id = ANY($1)`,
        [[ADMIN.id, THERAPIST.id]]
    );
}

function createApp() {
    const express = require('express');
    const cors = require('cors');
    const app = express();
    app.use(cors());
    app.use(express.json());
    // The dashboard also loads these; they are outside the billing scope.
    app.get(['/api/therapists', '/api/workshops'], (req, res) => res.json([]));
    app.use('/api/auth', require('../routes/auth'));
    app.use('/api/admin', require('../routes/admin'));
    app.use('/api/admin/sync', require('../routes/sync'));
    app.use('/api/pricing', require('../routes/pricing'));
    return app;
}

module.exports = { ADMIN, THERAPIST, PASSWORD, dates, addDays, event, events, db, resetDatabase, createApp };

if (require.main === module) {
    resetDatabase().then(() => createApp().listen(3001, '127.0.0.1', () => {
        console.log('Synthetic billing environment on http://localhost:3001');
    })).catch(error => {
        console.error(error.message);
        process.exit(1);
    });
}
