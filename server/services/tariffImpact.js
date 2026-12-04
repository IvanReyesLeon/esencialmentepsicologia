// Effect of a tariff change on the sessions that are still waiting to be invoiced.
const { createHash } = require('node:crypto');
const { pool } = require('../config/db');
const calendar = require('./calendarService');
const { getMadridDate, getMadridDayStart } = require('./tariffService');
const { loadPayments, mergePayments, CALENDAR_ID } = require('./billingSessions');

const HORIZON_DAYS = 366;

const isInvoiced = (session, submissions) => {
    const [year, month] = session.date.split('-').map(Number);
    return submissions.some(invoice => {
        if (String(invoice.therapist_id) !== String(session.therapistId)) return false;
        if (invoice.invoice_snapshot?.sessions?.some(item => item.id === session.id)) return true;
        return invoice.year === year && invoice.month === month - 1 &&
            !(invoice.excluded_session_ids || []).includes(session.id);
    });
};

const computeImpact = async ({ before, after, from }) => {
    const end = new Date(`${getMadridDate()}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + HORIZON_DAYS);
    const until = end.toISOString().slice(0, 10);
    const [events, therapistMap, submissions] = await Promise.all([
        calendar.getRawEvents(getMadridDayStart(from), getMadridDayStart(until), CALENDAR_ID),
        calendar.getTherapistMap(),
        pool.query('SELECT therapist_id, year, month, excluded_session_ids, invoice_snapshot FROM invoice_submissions')
    ]);

    const owners = await calendar.loadRecordedOwners(events);
    const describe = catalog => events
        .map(event => calendar.describeCalendarEvent(event, catalog, therapistMap, owners))
        .filter(session => session && !session.isManagement && !session.isLibre && session.therapistId &&
            session.date >= from);
    const current = describe(before);
    const payments = await loadPayments(pool, current);
    const previous = mergePayments(current, payments);
    const next = new Map(mergePayments(describe(after), payments).map(session => [session.id, session]));

    const sessions = [];
    let invoiced = 0;
    for (const session of previous) {
        const updated = next.get(session.id);
        if (session.paymentStatus === 'cancelled' || !updated) continue;
        // The catalog amount moves but a recorded, custom or collected price holds the session.
        if (session.tariffPrice === updated.tariffPrice && session.price === updated.price) continue;
        if (isInvoiced(session, submissions.rows)) {
            invoiced++;
            continue;
        }
        sessions.push({
            id: session.id, date: session.date, startTime: session.startTime.slice(0, 5),
            therapistName: session.therapistName, durationMinutes: session.durationMinutes,
            oldPrice: session.price, newPrice: updated.price
        });
    }

    const changed = sessions.filter(session => session.oldPrice !== session.newPrice);
    const cents = value => Math.round((value ?? 0) * 100);
    return {
        from,
        until,
        changed,
        changedCount: changed.length,
        protectedCount: sessions.length - changed.length,
        invoicedCount: invoiced,
        unresolvedCount: changed.filter(session => session.newPrice == null).length,
        difference: changed.reduce((sum, session) => sum + cents(session.newPrice) - cents(session.oldPrice), 0) / 100
    };
};

const impactToken = (change, impact) => createHash('sha256')
    .update(JSON.stringify([change.type, change.id ?? null, change.updates, impact.changed, impact.protectedCount, impact.invoicedCount]))
    .digest('hex');

module.exports = { computeImpact, impactToken };
