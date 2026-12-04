'use strict';

const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');

const database = process.env.BILLING_TEST_DATABASE_URL;
if (!database) {
    test('Billing integration requires the isolated PostgreSQL fixture', { skip: true }, () => {});
} else {
    const url = new URL(database);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.port, '55439');
    assert.equal(url.username, 'billing_qa');
    process.env.DATABASE = database;
    delete process.env.RESEND_API_KEY;

    const db = require('./config/db');
    const calendar = require('./services/calendarService');
    const therapists = require('./models/therapistQueries');
    const owner = 810001;
    const outsider = 810002;
    const adminId = 810003;
    const example = {
        id: 'billing-integration-paid',
        date: '2026-12-01',
        therapistId: owner,
        isLibre: false,
        price: 60
    };
    const excluded = { ...example, id: 'billing-integration-excluded', date: '2026-12-02', price: 70 };
    const outsiderEvent = { ...example, id: 'billing-integration-outsider', therapistId: outsider };
    const events = [example, excluded, outsiderEvent];
    calendar.getSessions = async () => events.map(session => ({ ...session }));
    calendar.getSessionById = async (_calendarId, id) => events.find(session => session.id === id);
    therapists.getAllTherapists = async () => [{ id: owner, full_name: 'Synthetic collaborator' }];
    const controller = require('./controllers/billingController');

    const user = { id: owner, therapist_id: owner, role: 'therapist' };
    const period = { year: 2026, month: 11 };

    async function request(handler, data = {}) {
        const req = { user, body: {}, query: period, params: { eventId: example.id }, ...data };
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(body) { this.body = body; return this; }
        };
        await controller[handler](req, res);
        return res;
    }

    async function cleanup() {
        await db.pool.query('DELETE FROM payment_audit_log WHERE user_id = ANY($1)', [[owner, outsider, adminId]]);
        await db.pool.query('DELETE FROM notifications WHERE user_id = ANY($1)', [[owner, outsider, adminId]]);
        await db.pool.query('DELETE FROM invoice_submissions WHERE therapist_id = $1', [owner]);
        await db.pool.query('DELETE FROM session_payments WHERE therapist_id = ANY($1)', [[owner, outsider]]);
        await db.pool.query('DELETE FROM users WHERE id = ANY($1)', [[owner, outsider, adminId]]);
        await db.pool.query('DELETE FROM therapists WHERE id = ANY($1)', [[owner, outsider]]);
    }

    before(async () => {
        await cleanup();
        await db.pool.query(
            "INSERT INTO therapists (id, full_name) VALUES ($1, 'Synthetic collaborator'), ($2, 'Synthetic colleague')",
            [owner, outsider]
        );
        await db.pool.query(
            `INSERT INTO users (id, username, email, password, role_id, therapist_id)
             VALUES ($1, 'qa_owner', 'owner@example.test', 'fixture', (SELECT id FROM roles WHERE name = 'therapist'), $1),
                    ($2, 'qa_outsider', 'other@example.test', 'fixture', (SELECT id FROM roles WHERE name = 'therapist'), $2),
                    ($3, 'qa_admin', 'admin@example.test', 'fixture', (SELECT id FROM roles WHERE name = 'admin'), NULL)`,
            [owner, outsider, adminId]
        );
        await db.pool.query(
            `INSERT INTO session_payments
                (event_id, therapist_id, session_date, payment_type, amount, original_price, modified_price, payment_date)
             VALUES ($1, $2, $3, 'cash', 58, 60, 58, '2026-12-01'),
                    ($4, $2, $5, 'transfer', 70, 70, NULL, '2026-12-02')`,
            [example.id, owner, example.date, excluded.id, excluded.date]
        );
    });

    after(async () => {
        await cleanup();
        await db.pool.end();
    });

    test('a therapist cannot edit a session owned by a different therapist', async () => {
        const result = await request('updateSessionPrice', {
            user: { id: outsider, therapist_id: outsider, role: 'therapist' },
            body: { modifiedPrice: 1, targetTherapistId: owner }
        });
        assert.equal(result.statusCode, 404);
    });

    test('paid session edit persists and preserves payment, and reset restores the effective tariff', async () => {
        const initial = await request('getMonthlyTherapistSessions');
        assert.equal(initial.body.sessions[0].price, 58);
        assert.equal(initial.body.sessions[0].canEditPrice, true);

        const changed = await request('updateSessionPrice', { body: { modifiedPrice: 61.25, originalPrice: 1 } });
        assert.equal(changed.statusCode, 200);
        assert.equal(changed.body.price, 61.25);
        assert.equal(changed.body.paidAmount, 58);

        const refreshed = await request('getMonthlyTherapistSessions');
        assert.equal(refreshed.body.summary.subtotal, 131.25);
        assert.equal(refreshed.body.sessions[0].originalPrice, 60);
        assert.equal(refreshed.body.sessions[0].paymentStatus, 'cash');

        const reset = await request('updateSessionPrice', { body: { resetToOriginal: true } });
        assert.equal(reset.body.price, 60);
        assert.equal(reset.body.modifiedPrice, null);
        assert.equal(reset.body.paidAmount, 58);

        const payment = (await db.pool.query(
            'SELECT *, payment_date::date::text AS recorded_payment_date FROM session_payments WHERE event_id = $1',
            [example.id]
        )).rows[0];
        assert.equal(payment.amount, '58.00');
        assert.equal(payment.modified_price, '58.00');
        assert.equal(payment.payment_type, 'cash');
        assert.equal(payment.recorded_payment_date, '2026-12-01');
        const audit = await db.pool.query('SELECT old_price, new_price FROM payment_audit_log WHERE event_id = $1 ORDER BY id', [example.id]);
        assert.deepEqual(audit.rows, [{ old_price: '58.00', new_price: '61.25' }, { old_price: '61.25', new_price: '60.00' }]);
        const notifications = await db.pool.query('SELECT count(*)::int AS count FROM notifications WHERE user_id = $1', [adminId]);
        assert.equal(notifications.rows[0].count, 2);

        const review = await request('getReviewSummary', {
            user: { id: adminId, role: 'admin' },
            query: { therapistId: owner, startDate: '2026-12-01', endDate: '2026-12-31' }
        });
        assert.equal(review.body.summary.cash.amount, 58);
    });

    test('submission recalculates trusted amounts and freezes the document', async () => {
        const body = {
            ...period, center_percentage: 40, irpf_percentage: 15, vatTreatment: 'STANDARD',
            invoice_number: 'QA-2026-12', excluded_session_ids: [excluded.id],
            subtotal: 1, center_amount: 0, sessions: [{ id: outsiderEvent.id, price: 1 }]
        };
        const foreignExclusion = await request('submitInvoice', { body: { ...body, excluded_session_ids: [outsiderEvent.id] } });
        assert.equal(foreignExclusion.statusCode, 400);
        const staleDraft = await request('submitInvoice', { body: { ...body, expected_subtotal: 58 } });
        assert.equal(staleDraft.statusCode, 409);

        const submissions = await Promise.all([
            request('submitInvoice', { body: { ...body, expected_subtotal: 60 } }),
            request('submitInvoice', { body: { ...body, expected_subtotal: 60 } })
        ]);
        assert.deepEqual(submissions.map(result => result.statusCode).sort(), [200, 409]);
        assert.equal(submissions.find(result => result.statusCode === 200).body.financial.totalAmount, 38.16);

        const status = await request('checkInvoiceStatus');
        const invoice = status.body.submission;
        assert.equal(invoice.subtotal, '60.00');
        assert.equal(invoice.total_amount, '38.16');
        assert.deepEqual(invoice.invoice_snapshot.sessions, [{
            id: example.id, date: example.date, price: 60, originalPrice: 60, modifiedPrice: null
        }]);

        const edit = await request('updateSessionPrice', { body: { modifiedPrice: 100 } });
        assert.equal(edit.statusCode, 409);
        const excludedEdit = await request('updateSessionPrice', {
            params: { eventId: excluded.id }, body: { modifiedPrice: 100 }
        });
        assert.equal(excludedEdit.statusCode, 200);
        assert.equal(excludedEdit.body.price, 100);
        const issued = await request('getInvoiceDetails', { query: { ...period, therapistId: owner } });
        assert.deepEqual(issued.body.snapshot, invoice.invoice_snapshot);

        example.date = '2027-01-03';
        const movedSession = await request('submitInvoice', {
            query: { year: 2027, month: 0 },
            body: { ...body, year: 2027, month: 0, expected_subtotal: 60 }
        });
        assert.equal(movedSession.statusCode, 409);
    });
}
