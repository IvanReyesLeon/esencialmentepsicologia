const db = require('../config/db');
const calendar = require('./calendarService');
const { getMadridDate, getMadridDayStart } = require('./tariffService');
const { applyBillingPrice } = require('./billingAmounts');

const CALENDAR_ID = 'esencialmentepsicologia@gmail.com';

class BillingError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function parsePeriod(year, month) {
    const y = Number(year);
    const m = Number(month);
    if (year == null || year === '' || month == null || month === '' ||
        !Number.isInteger(y) || y < 2000 || y > 9998 || !Number.isInteger(m) || m < 0 || m > 11) {
        throw new BillingError(400, 'Período de facturación no válido.');
    }
    return { year: y, month: m };
}

function datePeriod(date) {
    const [year, month] = date.split('-').map(Number);
    return { year, month: month - 1 };
}

function matchingPeriod(date, { year, month }) {
    return date?.startsWith(`${year}-${String(month + 1).padStart(2, '0')}-`);
}

async function transaction(work) {
    const client = await db.getClient();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function lockTherapistBilling(client, therapistId) {
    await client.query('SELECT pg_advisory_xact_lock(617340, $1::integer)', [therapistId]);
}

async function loadPayments(queryable, sessions) {
    if (!sessions.length) return new Map();
    const { rows } = await queryable.query(
        `SELECT sp.*, COALESCE(sp.event_id, s.google_event_id) AS event_id,
                COALESCE(sp.therapist_id, s.therapist_id) AS therapist_id,
                CASE WHEN NOT s.uses_tariff OR s.price IS DISTINCT FROM s.tariff_price
                    THEN s.price END AS stored_session_price
         FROM session_payments sp
         FULL JOIN sessions s ON s.google_event_id = sp.event_id AND s.therapist_id = sp.therapist_id
         WHERE sp.event_id = ANY($1) OR s.google_event_id = ANY($1)
         ORDER BY sp.id NULLS FIRST`,
        [sessions.map(session => session.id)]
    );
    return new Map(rows.map(payment => [payment.event_id, payment]));
}

function mergePayments(sessions, payments) {
    return sessions.map(session => {
        const payment = payments.get(session.id);
        return applyBillingPrice(session, String(payment?.therapist_id) === String(session.therapistId) ? payment : null);
    });
}

async function loadCalendarMonth(therapistId, period) {
    const { year, month } = period;
    const first = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const next = month === 11 ? `${year + 1}-01-01` : `${year}-${String(month + 2).padStart(2, '0')}-01`;
    const sessions = await calendar.getSessions(CALENDAR_ID, getMadridDayStart(first), getMadridDayStart(next), null);
    return sessions.filter(session =>
        String(session.therapistId) === String(therapistId) &&
        matchingPeriod(session.date ?? getMadridDate(session.start), period) && !session.isLibre);
}

async function loadOwnedSession(req) {
    const { eventId } = req.params;
    if (!eventId || eventId.length > 1024) throw new BillingError(400, 'Identificador de sesión no válido.');
    const session = await calendar.getSessionById(CALENDAR_ID, eventId);
    if (!session?.therapistId || (req.user.role !== 'admin' &&
        String(req.user.therapist_id) !== String(session.therapistId))) {
        throw new BillingError(404, 'Sesión no encontrada.');
    }
    return session;
}

async function lockSession(client, session) {
    await lockTherapistBilling(client, session.therapistId);
    const result = await client.query(
        `SELECT sp.*, sp.session_date::text AS stored_date
         FROM session_payments sp WHERE event_id = $1 FOR UPDATE`,
        [session.id]
    );
    const payment = result.rows[0];
    if (payment && String(payment.therapist_id) !== String(session.therapistId)) {
        throw new BillingError(409, 'La asignación en Calendar y en facturación requiere revisión.');
    }
    const synced = await client.query(
        `SELECT price AS stored_session_price FROM sessions
         WHERE google_event_id = $1 AND therapist_id = $2
            AND (NOT uses_tariff OR price IS DISTINCT FROM tariff_price)`,
        [session.id, session.therapistId]
    );
    return payment || synced.rowCount ? { ...synced.rows[0], ...payment } : null;
}

async function assertSessionNotIssued(client, session, payment) {
    const currentPeriod = datePeriod(session.date);
    const recordedPeriod = payment?.stored_date ? datePeriod(payment.stored_date) : currentPeriod;
    const { rowCount } = await client.query(
        `SELECT 1 FROM invoice_submissions
         WHERE (therapist_id = $1
                AND ((year = $2 AND month = $3) OR (year = $4 AND month = $5))
                AND NOT (
                    COALESCE(excluded_session_ids, '[]'::jsonb) @> jsonb_build_array($6::text)
                ))
            OR (invoice_snapshot -> 'sessions') @> $7::jsonb
         LIMIT 1`,
        [session.therapistId, currentPeriod.year, currentPeriod.month,
            recordedPeriod.year, recordedPeriod.month, session.id, JSON.stringify([{ id: session.id }])]
    );
    if (rowCount) throw new BillingError(409, 'El período o la sesión ya pertenece a una factura presentada.');
}

async function assertSessionsNotPreviouslyInvoiced(client, therapistId, sessions, currentPeriod) {
    const eventIds = sessions.map(session => session.id);
    if (!eventIds.length) return;
    const { rowCount } = await client.query(
        `SELECT 1
         FROM invoice_submissions submission
         WHERE submission.therapist_id = $1
           AND (submission.year <> $2 OR submission.month <> $3)
           AND (
               submission.invoice_snapshot -> 'sessions' @> $4::jsonb
               OR EXISTS (
                   SELECT 1 FROM session_payments payment
                   WHERE payment.event_id = ANY($5::text[])
                     AND payment.therapist_id = submission.therapist_id
                     AND payment.session_date IS NOT NULL
                     AND EXTRACT(YEAR FROM payment.session_date) = submission.year
                     AND EXTRACT(MONTH FROM payment.session_date) - 1 = submission.month
                     AND NOT (
                         COALESCE(submission.excluded_session_ids, '[]'::jsonb)
                         @> jsonb_build_array(payment.event_id)
                     )
               )
           )
         LIMIT 1`,
        [therapistId, currentPeriod.year, currentPeriod.month,
            JSON.stringify(eventIds.map(id => ({ id }))), eventIds]
    );
    if (rowCount) throw new BillingError(409, 'Una sesión ya incluida en otra factura no puede volver a facturarse.');
}

module.exports = {
    CALENDAR_ID, BillingError, parsePeriod, transaction, lockTherapistBilling,
    loadPayments, mergePayments, loadCalendarMonth, loadOwnedSession, lockSession,
    assertSessionNotIssued, assertSessionsNotPreviouslyInvoiced
};
