const { getSessions, getWeeklySummary, getWeeksOfMonth } = require('../services/calendarService');
const { Resend } = require('resend');
const { getAllTherapists } = require('../models/therapistQueries');
const pool = require('../config/db');
const {
    closePercentageNotice, findUsualPercentage, recordPercentageNotice
} = require('../services/percentageNotice');
const { getMadridDate, getMadridDayStart, isCalendarDate } = require('../services/tariffService');
const {
    applyBillingPrice, calculateInvoiceAmounts, getCollectedAmount, getRecordedPaymentAmount
} = require('../services/billingAmounts');
const {
    CALENDAR_ID, BillingError, parsePeriod, transaction, lockTherapistBilling,
    loadPayments, mergePayments, loadCalendarMonth, loadOwnedSession, lockSession, assertSessionNotIssued,
    assertSessionsNotPreviouslyInvoiced
} = require('../services/billingSessions');

function respondBillingError(res, error, message) {
    if (error instanceof BillingError) return res.status(error.status).json({ message: error.message });
    console.error(message, { code: error.code });
    return res.status(500).json({ message });
}

function requestedPeriod(query) {
    const [year, month] = getMadridDate().split('-').map(Number);
    return parsePeriod(query.year ?? year, query.month ?? month - 1);
}

/**
 * Get weeks of a month
 */
exports.getWeeks = async (req, res) => {
    try {
        const { year: y, month: m } = requestedPeriod(req.query);

        const weeks = getWeeksOfMonth(y, m);

        res.json({
            year: y,
            month: m,
            weeks
        });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron cargar las semanas.');
    }
};

/**
 * Get weekly billing summary for admin (all therapists)
 */
exports.getWeeklySummaryAdmin = async (req, res) => {
    try {
        const { year: y, month: m } = requestedPeriod(req.query);
        const w = Number(req.query.week ?? 1);

        const weeks = getWeeksOfMonth(y, m);
        const selectedWeek = weeks[w - 1];

        if (!selectedWeek) {
            return res.status(400).json({ message: 'Invalid week number' });
        }

        const therapists = await getAllTherapists();
        const summary = await getWeeklySummary(
            CALENDAR_ID,
            selectedWeek.start,
            selectedWeek.end,
            therapists
        );

        const sessions = summary.byTherapist.flatMap(therapist => therapist.sessions);
        const payments = await loadPayments(pool, sessions);

        for (const therapist of summary.byTherapist) {
            therapist.sessions = mergePayments(therapist.sessions, payments);
            const billable = therapist.sessions.filter(session => !session.isLibre && session.paymentStatus !== 'cancelled');
            const paid = billable.filter(session => ['cash', 'transfer', 'bizum'].includes(session.paymentStatus));
            const pending = billable.filter(session => ['pending', 'unpaid'].includes(session.paymentStatus));
            therapist.totalAmount = billable.reduce((sum, session) => sum + (session.price ?? 0), 0);
            therapist.paidAmount = paid.reduce((sum, session) =>
                sum + (session.paidAmount ?? session.price ?? 0), 0);
            therapist.pendingAmount = pending.reduce((sum, session) => sum + (session.price ?? 0), 0);
            therapist.paidCount = paid.length;
            therapist.pendingCount = pending.length;
        }

        summary.summary.totalAmount = summary.byTherapist.reduce((sum, t) => sum + t.totalAmount, 0);
        summary.summary.paidAmount = summary.byTherapist.reduce((sum, t) => sum + t.paidAmount, 0);
        summary.summary.pendingAmount = summary.byTherapist.reduce((sum, t) => sum + t.pendingAmount, 0);
        summary.summary.paidSessions = summary.byTherapist.reduce((sum, t) => sum + t.paidCount, 0);
        summary.summary.pendingSessions = summary.byTherapist.reduce((sum, t) => sum + t.pendingCount, 0);

        res.json({
            week: {
                number: w,
                ...selectedWeek
            },
            ...summary
        });

    } catch (error) {
        return respondBillingError(res, error, 'No se pudo cargar el resumen semanal.');
    }
};

/**
 * Get sessions for a therapist (their own sessions only)
 */
exports.getTherapistSessions = async (req, res) => {
    try {
        const { therapist_id } = req.user;

        if (!therapist_id) {
            return res.status(400).json({ message: 'User is not linked to a therapist profile' });
        }

        // Get therapist info
        const therapists = await getAllTherapists();
        const me = therapists.find(t => String(t.id) === String(therapist_id));

        if (!me) {
            return res.status(400).json({ message: 'Therapist profile not found' });
        }

        const { year: y, month: m } = requestedPeriod(req.query);
        const w = Number(req.query.week ?? 1);

        const weeks = getWeeksOfMonth(y, m);
        const selectedWeek = weeks[w - 1];

        if (!selectedWeek) {
            return res.status(400).json({ message: 'Invalid week number' });
        }

        // Get ALL sessions first (no colorId filter)
        const allSessions = await getSessions(
            CALENDAR_ID,
            selectedWeek.start,
            selectedWeek.end,
            null // No filter - we'll filter by therapistId below
        );

        const owned = allSessions.filter(session => String(session.therapistId) === String(therapist_id));
        const sessions = mergePayments(owned, await loadPayments(pool, owned));
        const billable = sessions.filter(session => !session.isLibre && session.paymentStatus !== 'cancelled');
        const paid = billable.filter(session => ['cash', 'transfer', 'bizum'].includes(session.paymentStatus));
        const pending = billable.filter(session => ['pending', 'unpaid'].includes(session.paymentStatus));
        const paidAmount = paid.reduce((sum, session) => sum + (session.paidAmount ?? session.price ?? 0), 0);
        const pendingAmount = pending.reduce((sum, session) => sum + (session.price ?? 0), 0);

        res.json({
            therapist: me.full_name,
            week: {
                number: w,
                ...selectedWeek
            },
            sessions,
            summary: {
                totalSessions: billable.length,
                paidSessions: paid.length,
                pendingSessions: pending.length,
                totalAmount: billable.reduce((sum, session) => sum + (session.price ?? 0), 0),
                paidAmount,
                pendingAmount
            }
        });

    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron cargar las sesiones semanales.');
    }
};

/**
 * Get global sessions for payment management (flat list, date range)
 */
exports.getGlobalSessions = async (req, res) => {
    try {
        const { therapist_id, role } = req.user;
        const { targetTherapistId, startDate, endDate } = req.query;
        if (role !== 'admin' && !therapist_id) {
            throw new BillingError(403, 'Se requiere un perfil de terapeuta.');
        }

        const year = getMadridDate(new Date()).slice(0, 4);
        const first = startDate || `${year}-01-01`;
        const last = endDate || `${year}-12-31`;
        if (!isCalendarDate(first) || !isCalendarDate(last) || first > last) {
            throw new BillingError(400, 'Intervalo de fechas no válido.');
        }
        const start = getMadridDayStart(first);
        const nextDay = new Date(`${last}T00:00:00Z`);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        const end = getMadridDayStart(nextDay.toISOString().slice(0, 10));
        const therapistId = role === 'admin' ? targetTherapistId : therapist_id;
        const events = await getSessions(CALENDAR_ID, start, end, null);
        const inRange = events.filter(session => session.date >= first && session.date <= last);
        const sessions = inRange.filter(session => session.therapistId &&
            (!therapistId || String(session.therapistId) === String(therapistId)));
        const priced = mergePayments(sessions, await loadPayments(pool, sessions));
        // Sessions nobody owns yet are listed apart for administration, outside every total.
        const unassigned = role === 'admin' && !therapistId
            ? inRange.filter(session => !session.therapistId && !session.isLibre)
                .map(({ id, title, date, startTime, durationMinutes }) => ({ id, title, date, startTime, durationMinutes }))
            : [];
        return res.json({ sessions: priced.sort((a, b) => Date.parse(b.start) - Date.parse(a.start)), unassigned });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron cargar las sesiones.');
    }
};

exports.markSessionPaid = async (req, res) => {
    try {
        const { paymentType, paymentDate } = req.body;
        if (![null, 'pending', 'unpaid', 'cancelled', 'cash', 'transfer', 'bizum'].includes(paymentType)) {
            throw new BillingError(400, 'Estado de pago no válido.');
        }
        if (paymentDate && !isCalendarDate(paymentDate)) throw new BillingError(400, 'Fecha de pago no válida.');
        const session = await loadOwnedSession(req);
        await transaction(async client => {
            const payment = await lockSession(client, session);
            await assertSessionNotIssued(client, session, payment);
            const oldStatus = payment?.payment_type ?? 'pending';
            if (req.user.role !== 'admin' && ['cash', 'transfer', 'bizum'].includes(oldStatus) &&
                (!payment.marked_at || Date.now() - new Date(payment.marked_at).getTime() > 86400000)) {
                throw new BillingError(403, 'Han pasado más de 24 horas desde que marcaste esta sesión.');
            }

            const newStatus = paymentType ?? 'pending';
            const priced = applyBillingPrice(session, payment);
            const newPaid = ['cash', 'transfer', 'bizum'].includes(newStatus);
            const collected = newPaid ? getCollectedAmount(payment) ?? priced.price : null;
            if (newPaid && (collected == null || session.isLibre)) {
                throw new BillingError(409, 'La sesión debe tener un precio válido antes de registrar el pago.');
            }

            await client.query(
                `INSERT INTO session_payments
                    (event_id, therapist_id, payment_type, marked_at, payment_date,
                     session_date, session_title, original_price, amount, billing_use_tariff, billing_frozen_price)
                 VALUES ($1, $2, $3, NOW(), $4, $5, $6, $7, $8, true, $9)
                 ON CONFLICT (event_id) DO UPDATE SET payment_type = EXCLUDED.payment_type,
                    marked_at = NOW(),
                    payment_date = CASE WHEN EXCLUDED.payment_type IS DISTINCT FROM session_payments.payment_type
                        THEN EXCLUDED.payment_date
                        ELSE COALESCE(EXCLUDED.payment_date, session_payments.payment_date) END,
                    reviewed_at = CASE WHEN EXCLUDED.payment_type IS DISTINCT FROM session_payments.payment_type
                        THEN NULL ELSE session_payments.reviewed_at END,
                    reviewed_by = CASE WHEN EXCLUDED.payment_type IS DISTINCT FROM session_payments.payment_type
                        THEN NULL ELSE session_payments.reviewed_by END,
                    billing_frozen_price = EXCLUDED.billing_frozen_price,
                    amount = CASE WHEN EXCLUDED.payment_type IN ('cash', 'transfer', 'bizum')
                        THEN COALESCE(EXCLUDED.amount, session_payments.amount)
                        ELSE session_payments.amount END,
                    session_date = EXCLUDED.session_date,
                    original_price = COALESCE(session_payments.original_price, EXCLUDED.original_price)`,
                [session.id, session.therapistId, newStatus, paymentDate || null, session.date,
                    session.title || null, priced.originalPrice, collected, newPaid ? priced.originalPrice : null]
            );

            await client.query(
                `INSERT INTO payment_audit_log
                    (event_id, user_id, action, old_status, new_status, payment_date)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [session.id, req.user.id, newStatus === 'pending' ? 'reverted' :
                    oldStatus === 'pending' ? 'marked_paid' : 'changed', oldStatus, newStatus, paymentDate || null]
            );
        });
        return res.json({ success: true, eventId: session.id, paymentType });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudo actualizar el estado de pago.');
    }
};

async function changeSessionPrice(req, res, reset) {
    try {
        const amount = req.body.modifiedPrice;
        if (!reset && (typeof amount !== 'number' || !Number.isFinite(amount) ||
            amount < 0 || amount > 99999999.99 || Number(amount.toFixed(2)) !== amount)) {
            throw new BillingError(400, 'Introduce un importe válido con un máximo de dos decimales.');
        }

        const session = await loadOwnedSession(req);
        if (session.isLibre || (reset && session.price == null)) {
            throw new BillingError(409, 'La sesión no tiene una tarifa aplicable que pueda restablecerse.');
        }

        const priced = await transaction(async client => {
            const payment = await lockSession(client, session);
            await assertSessionNotIssued(client, session, payment);
            if (payment?.payment_type === 'cancelled') throw new BillingError(409, 'La sesión está anulada.');

            const previous = applyBillingPrice(session, payment);
            if ((reset && payment?.billing_use_tariff && payment.billing_price_override == null &&
                    previous.price === session.price) ||
                (!reset && previous.modifiedPrice === amount)) {
                return previous;
            }

            const { rows } = await client.query(
                `INSERT INTO session_payments
                    (event_id, therapist_id, payment_type, session_date, original_price,
                     billing_price_override, billing_use_tariff, billing_frozen_price)
                 VALUES ($1, $2, 'pending', $3, $4, $5, $6, $7)
                 ON CONFLICT (event_id) DO UPDATE SET
                    billing_price_override = EXCLUDED.billing_price_override,
                    billing_use_tariff = EXCLUDED.billing_use_tariff,
                    billing_frozen_price = CASE WHEN EXCLUDED.billing_use_tariff
                        THEN EXCLUDED.billing_frozen_price ELSE session_payments.billing_frozen_price END,
                    updated_at = NOW()
                 RETURNING *`,
                [session.id, session.therapistId, session.date, previous.originalPrice, reset ? null : amount, reset,
                    reset && ['cash', 'transfer', 'bizum'].includes(previous.paymentStatus) ? session.price : null]
            );
            const result = applyBillingPrice(session, rows[0]);
            await client.query(
                `INSERT INTO payment_audit_log (event_id, user_id, action, old_status, new_status, old_price, new_price)
                 VALUES ($1, $2, $3, $4, $4, $5, $6)`,
                [session.id, req.user.id, reset ? 'price_reset' : 'price_updated',
                    previous.paymentStatus, previous.price, result.price]
            );

            const message = `Se ha ${reset ? 'restablecido' : 'actualizado'} la tarifa de facturación de una sesión del ${session.date}, de ${previous.price ?? 'sin tarifa'} a ${result.price} €.`;
            await client.query(
                `INSERT INTO notifications (user_id, message, type)
                 SELECT u.id, $1, 'info'
                 FROM users u LEFT JOIN roles r ON r.id = u.role_id
                 WHERE u.role = 'admin' OR r.name = 'admin' OR ($2::boolean AND u.therapist_id = $3)`,
                [message, req.user.role === 'admin', session.therapistId]
            );
            return result;
        });

        const { price, originalPrice, modifiedPrice, tariffPrice, paidAmount } = priced;
        return res.json({ success: true, eventId: session.id, price, originalPrice, modifiedPrice,
            tariffPrice, paidAmount, resetToOriginal: reset });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudo actualizar el precio de la sesión.');
    }
}

exports.updateSessionPrice = (req, res) => changeSessionPrice(req, res, req.body.resetToOriginal === true);

exports.revokePriceChange = (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ message: 'Solo el administrador puede restablecer este precio.' });
    return changeSessionPrice(req, res, true);
};

exports.getMonthlyTherapistSessions = async (req, res) => {
    try {
        const { therapist_id } = req.user;
        if (!therapist_id) throw new BillingError(400, 'Se requiere un perfil de terapeuta.');
        const period = parsePeriod(req.query.year, req.query.month);
        const issued = await pool.query(
            'SELECT invoice_snapshot FROM invoice_submissions WHERE therapist_id = $1 AND year = $2 AND month = $3',
            [therapist_id, period.year, period.month]
        );
        const snapshot = issued.rows[0]?.invoice_snapshot;
        if (snapshot?.financial && Array.isArray(snapshot.sessions)) {
            return res.json({
                ...period,
                sessions: snapshot.sessions.map(session => ({ ...session, canEditPrice: false })),
                hasPending: false,
                pendingCount: 0,
                summary: { totalSessions: snapshot.sessions.length, subtotal: snapshot.financial.subtotal }
            });
        }
        const events = await loadCalendarMonth(therapist_id, period);
        const sessions = mergePayments(events, await loadPayments(pool, events))
            .filter(session => session.paymentStatus !== 'cancelled')
            .map(session => ({ ...session, canEditPrice: issued.rowCount === 0 }));

        const pendingCount = sessions.filter(session => ['pending', 'unpaid'].includes(session.paymentStatus) &&
            session.price !== 0).length;
        const unresolvedCount = sessions.filter(session => session.price == null).length;
        return res.json({
            ...period,
            sessions,
            hasPending: pendingCount > 0,
            pendingCount,
            unresolvedCount,
            message: pendingCount ? `Hay ${pendingCount} sesiones pendientes de confirmar el pago.` : undefined,
            summary: {
                totalSessions: sessions.length,
                subtotal: sessions.reduce((sum, session) => sum + (session.price ?? 0), 0)
            }
        });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron cargar las sesiones del mes.');
    }
};

/**
 * Get all months with session counts (for navigation)
 */
exports.getMonthsOverview = async (req, res) => {
    try {
        const currentYear = Number(getMadridDate().slice(0, 4));
        const months = [];

        for (let m = 0; m < 12; m++) {
            months.push({
                month: m,
                name: new Date(Date.UTC(currentYear, m, 1, 12))
                    .toLocaleDateString('es-ES', { month: 'long', timeZone: 'UTC' }),
                year: currentYear
            });
        }

        res.json({ year: currentYear, months });
    } catch (error) {
        console.error('Months overview error:', error);
        res.status(500).json({ message: 'Error getting months' });
    }
};

/**
 * Get therapist's own billing data
 */
exports.getMyBillingData = async (req, res) => {
    try {
        const { therapist_id } = req.user;

        if (!therapist_id) {
            return res.status(400).json({ message: 'User is not linked to a therapist profile' });
        }

        const result = await pool.query(
            'SELECT * FROM therapist_billing_data WHERE therapist_id = $1',
            [therapist_id]
        );

        if (result.rows.length === 0) {
            // Return empty data structure
            return res.json({
                full_name: '',
                nif: '',
                address_line1: '',
                address_line2: '',
                city: '',
                postal_code: '',
                iban: '',
                phone: '',
                email: ''
            });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Get billing data error:', error);
        res.status(500).json({ message: 'Error getting billing data' });
    }
};

/**
 * Update therapist's own billing data
 */
exports.updateMyBillingData = async (req, res) => {
    try {
        const { therapist_id } = req.user;
        const { full_name, nif, address_line1, address_line2, city, postal_code, iban, phone, email } = req.body;

        if (!therapist_id) {
            return res.status(400).json({ message: 'User is not linked to a therapist profile' });
        }

        // Check if record exists
        const existing = await pool.query(
            'SELECT id FROM therapist_billing_data WHERE therapist_id = $1',
            [therapist_id]
        );

        if (existing.rows.length === 0) {
            // Insert new record
            await pool.query(
                `INSERT INTO therapist_billing_data 
                (therapist_id, full_name, nif, address_line1, address_line2, city, postal_code, iban, phone, email)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [therapist_id, full_name, nif, address_line1, address_line2, city, postal_code, iban, phone, email]
            );
        } else {
            // Update existing record
            await pool.query(
                `UPDATE therapist_billing_data 
                SET full_name = $1, nif = $2, address_line1 = $3, address_line2 = $4,
                    city = $5, postal_code = $6, iban = $7, phone = $8, email = $9, updated_at = NOW()
                WHERE therapist_id = $10`,
                [full_name, nif, address_line1, address_line2, city, postal_code, iban, phone, email, therapist_id]
            );
        }

        res.json({ message: 'Billing data updated successfully' });
    } catch (error) {
        console.error('Update billing data error:', error);
        res.status(500).json({ message: 'Error updating billing data' });
    }
};

/**
 * Get center billing data (all users can view)
 */
exports.getCenterBillingData = async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM center_billing_data ORDER BY id LIMIT 1');

        if (result.rows.length === 0) {
            return res.json({
                name: 'Esencialmente Psicología',
                legal_name: '',
                nif: '',
                address_line1: '',
                address_line2: '',
                city: '',
                postal_code: ''
            });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Get center data error:', error);
        res.status(500).json({ message: 'Error getting center data' });
    }
};

/**
 * Update center billing data (admin only)
 */
exports.updateCenterBillingData = async (req, res) => {
    try {
        // Check if user is admin
        if (req.user.role !== 'admin') {
            return res.status(403).json({ message: 'Only admins can update center data' });
        }

        const { name, legal_name, nif, address_line1, address_line2, city, postal_code } = req.body;

        // Check if record exists
        const existing = await pool.query('SELECT id FROM center_billing_data LIMIT 1');

        if (existing.rows.length === 0) {
            // Insert new record
            await pool.query(
                `INSERT INTO center_billing_data 
                (name, legal_name, nif, address_line1, address_line2, city, postal_code)
                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [name, legal_name, nif, address_line1, address_line2, city, postal_code]
            );
        } else {
            // Update existing record
            await pool.query(
                `UPDATE center_billing_data 
                SET name = $1, legal_name = $2, nif = $3, address_line1 = $4,
                    address_line2 = $5, city = $6, postal_code = $7, updated_at = NOW()
                WHERE id = (SELECT id FROM center_billing_data LIMIT 1)`,
                [name, legal_name, nif, address_line1, address_line2, city, postal_code]
            );
        }

        res.json({ message: 'Center data updated successfully' });
    } catch (error) {
        console.error('Update center data error:', error);
        res.status(500).json({ message: 'Error updating center data' });
    }
};

/**
 * Submit invoice for a month
 */
exports.submitInvoice = async (req, res) => {
    try {
        const { therapist_id } = req.user;
        if (!therapist_id) throw new BillingError(400, 'Se requiere un perfil de terapeuta.');
        const { year, month } = parsePeriod(req.body.year, req.body.month);
        const { invoice_number, excluded_session_ids = [], expected_subtotal } = req.body;
        const vatTreatment = req.body.vatTreatment ?? req.body.vat_treatment;
        const numCenterPercentage = Number(req.body.center_percentage);
        const numIrpfPercentage = Number(req.body.irpf_percentage);

        if (!['EXEMPT', 'STANDARD'].includes(vatTreatment) ||
            req.body.center_percentage == null || req.body.center_percentage === '' ||
            !Number.isInteger(numCenterPercentage) || numCenterPercentage < 0 || numCenterPercentage > 100 ||
            req.body.irpf_percentage == null || req.body.irpf_percentage === '' ||
            ![0, 7, 15].includes(numIrpfPercentage)) {
            throw new BillingError(400, 'Comprueba el porcentaje del centro, la retención de IRPF y el tratamiento del IVA.');
        }
        if (!Array.isArray(excluded_session_ids) || !excluded_session_ids.every(id => typeof id === 'string') ||
            new Set(excluded_session_ids).size !== excluded_session_ids.length ||
            (invoice_number != null && (typeof invoice_number !== 'string' || invoice_number.length > 50))) {
            throw new BillingError(400, 'Comprueba el número de factura y las sesiones excluidas.');
        }

        const me = (await getAllTherapists()).find(therapist => String(therapist.id) === String(therapist_id));
        if (!me) throw new BillingError(400, 'No se encontró el perfil de terapeuta.');
        const therapistName = me.full_name;
        const events = await loadCalendarMonth(therapist_id, { year, month });
        const excludedCount = excluded_session_ids.length;

        const financial = await transaction(async client => {
            await lockTherapistBilling(client, therapist_id);
            const existing = await client.query(
                'SELECT 1 FROM invoice_submissions WHERE therapist_id = $1 AND month = $2 AND year = $3',
                [therapist_id, month, year]
            );
            if (existing.rowCount) throw new BillingError(409, 'Ya se ha presentado una factura para este mes.');

            const payments = await loadPayments(client, events);
            const knownSessions = mergePayments(events, payments).filter(session => session.paymentStatus !== 'cancelled');
            await assertSessionsNotPreviouslyInvoiced(client, therapist_id, knownSessions, { year, month });
            const knownIds = new Set(knownSessions.map(session => session.id));
            if (!excluded_session_ids.every(id => knownIds.has(id))) {
                throw new BillingError(400, 'Hay sesiones excluidas que no pertenecen a este período o terapeuta.');
            }
            if (knownSessions.some(session => ['pending', 'unpaid'].includes(session.paymentStatus) && session.price !== 0)) {
                throw new BillingError(409, 'Confirma los pagos pendientes antes de presentar la factura.');
            }

            const exclusions = new Set(excluded_session_ids);
            const included = knownSessions.filter(session => !exclusions.has(session.id));
            if (included.some(session => session.price == null)) {
                throw new BillingError(409, 'Hay sesiones sin tarifa. Revisa sus precios antes de presentar la factura.');
            }
            const sessions = included.filter(session => session.price > 0)
                .map(({ id, date, price, originalPrice, modifiedPrice }) => ({ id, date, price, originalPrice, modifiedPrice }));

            if (!sessions.length) throw new BillingError(400, 'La factura debe incluir al menos una sesión con importe.');
            const totals = calculateInvoiceAmounts(sessions, numCenterPercentage, numIrpfPercentage, vatTreatment);
            if (expected_subtotal !== undefined && expected_subtotal !== totals.subtotal) {
                throw new BillingError(409, 'El subtotal ha cambiado. Recarga la pre-factura y revisa los importes.');
            }

            const therapistData = (await client.query(
                'SELECT * FROM therapist_billing_data WHERE therapist_id = $1', [therapist_id]
            )).rows[0] || {};
            const centerData = (await client.query('SELECT * FROM center_billing_data ORDER BY id LIMIT 1')).rows[0] || {};
            const snapshot = {
                version: 2,
                issuedAt: new Date().toISOString(),
                invoiceNumber: invoice_number || null,
                therapist: {
                    fullName: therapistData.full_name || therapistName,
                    nif: therapistData.nif || '',
                    addressLine1: therapistData.address_line1 || '',
                    addressLine2: therapistData.address_line2 || '',
                    city: therapistData.city || '',
                    postalCode: therapistData.postal_code || '',
                    iban: therapistData.iban || ''
                },
                center: {
                    name: centerData.name || 'Esencialmente Psicología',
                    legalName: centerData.legal_name || '',
                    nif: centerData.nif || '',
                    addressLine1: centerData.address_line1 || '',
                    addressLine2: centerData.address_line2 || '',
                    city: centerData.city || '',
                    postalCode: centerData.postal_code || ''
                },
                sessions,
                financial: totals
            };
            const usual = await findUsualPercentage(client, therapist_id);
            const { rows: [invoice] } = await client.query(
                `INSERT INTO invoice_submissions
                    (therapist_id, month, year, subtotal, center_percentage, center_amount, irpf_percentage,
                     irpf_amount, iva_percentage, iva_amount, total_amount, invoice_number, excluded_session_ids,
                     vat_treatment, vat_exemption_reason, invoice_snapshot)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                 RETURNING id`,
                [therapist_id, month, year, totals.subtotal, numCenterPercentage, totals.centerAmount,
                    numIrpfPercentage, totals.irpfAmount, totals.vatPercentage, totals.vatAmount, totals.totalAmount,
                    invoice_number || null, JSON.stringify(excluded_session_ids), vatTreatment,
                    totals.vatExemptionReason, JSON.stringify(snapshot)]
            );
            await recordPercentageNotice(client, {
                invoiceId: invoice.id, therapistId: therapist_id, therapistName, month, year,
                userId: req.user.id, totals, usual
            });
            return totals;
        });

        const {
            subtotal: numSubtotal, centerAmount: numCenterAmount, baseDisponible: base,
            irpfAmount: numIrpfAmount, vatPercentage: finalIvaPercentage,
            vatAmount: finalIvaAmount, totalAmount: finalTotalAmount
        } = financial;

        // --- Send Email Notification to Admin ---
        if (process.env.RESEND_API_KEY) {
            try {
                const resend = new Resend(process.env.RESEND_API_KEY);
                const monthName = new Date(year, month).toLocaleDateString('es-ES', { month: 'long' });
                const adminEmail = 'abecerrapsicologa@gmail.com'; // Target email from requirements

                let exclusionWarning = '';
                if (excludedCount > 0) {
                    exclusionWarning = `
                        <div style="background-color: #fff3cd; border: 1px solid #ffeeba; color: #856404; padding: 10px; margin: 10px 0; border-radius: 4px;">
                            <strong>⚠️ Atención:</strong> Esta factura excluye explicitamente <strong>${excludedCount} sesión(es)</strong> del total mensual.
                        </div>
                    `;
                }

                let ivaLine = '';
                if (vatTreatment === 'EXEMPT') {
                    ivaLine = `<li><strong>IVA:</strong> Exento (Prestación sanitaria exenta)</li>`;
                } else if (finalIvaPercentage > 0) {
                    ivaLine = `<li><strong>IVA (${finalIvaPercentage}%):</strong> ${finalIvaAmount}€</li>`;
                }

                await resend.emails.send({
                    from: 'Esencialmente Psicología <facturacion@esencialmentepsicologia.com>',
                    to: [adminEmail],
                    subject: `Nueva Factura Presentada - ${therapistName} - ${monthName} ${year}`,
                    html: `
                        <h2>Nueva Factura Presentada</h2>
                        <p><strong>Terapeuta:</strong> ${therapistName}</p>
                        <p><strong>Período:</strong> ${monthName} ${year}</p>
                        <hr>
                        <h3>Resumen</h3>
                        <ul>
                            <li><strong>Subtotal:</strong> ${numSubtotal}€</li>
                            <li><strong>Retención Centro (${numCenterPercentage}%):</strong> ${numCenterAmount}€</li>
                            <li><strong>Base Disponible:</strong> ${base.toFixed(2)}€</li>
                            ${ivaLine}
                            <li><strong>IRPF (${numIrpfPercentage}%):</strong> ${numIrpfAmount}€</li>
                            <li><strong>Total a Percibir:</strong> ${finalTotalAmount}€</li>
                        </ul>
                        ${exclusionWarning}
                        <p>
                            <a href="https://esencialmentepsicologia.onrender.com/admin/dashboard" style="background-color: #4CAF50; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">
                                Ver Factura en Panel Admin
                            </a>
                        </p>
                    `
                });
                console.log('Factura notification email sent to admin');
            } catch (emailError) {
                console.error('Error sending invoice email:', emailError);
                // Don't fail the request if email fails
            }
        }

        return res.json({ message: 'Factura presentada correctamente', financial });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ message: 'Ya existe una factura con esos datos.' });
        return respondBillingError(res, error, 'No se pudo presentar la factura.');
    }
};

/**
 * Check if invoice is submitted
 */
exports.checkInvoiceStatus = async (req, res) => {
    try {
        const { therapist_id } = req.user;
        const { month, year } = req.query;

        if (!therapist_id) {
            return res.status(400).json({ message: 'User is not linked to a therapist profile' });
        }

        const result = await pool.query(
            'SELECT * FROM invoice_submissions WHERE therapist_id = $1 AND month = $2 AND year = $3',
            [therapist_id, month, year]
        );

        if (result.rows.length > 0) {
            return res.json({
                submitted: true,
                submission: result.rows[0]
            });
        }

        res.json({ submitted: false });
    } catch (error) {
        console.error('Error checking invoice status:', error);
        res.status(500).json({ message: 'Error checking invoice status' });
    }
};

/**
 * Validate (approve) a submitted invoice
 */
exports.validateInvoiceSubmission = async (req, res) => {
    try {
        const { therapistId, month, year, validated, paymentDate } = req.body;

        // Get user ID
        const userRes = await pool.query('SELECT id FROM users WHERE therapist_id = $1', [therapistId]);
        const targetUserId = userRes.rows[0]?.id;

        const client = await pool.getClient();
        try {
            await client.query('BEGIN');

            await client.query(
                `UPDATE invoice_submissions
                 SET validated = $1, payment_date = $2
                 WHERE therapist_id = $3 AND month = $4 AND year = $5`,
                [validated, paymentDate || null, therapistId, month, year]
            );

            // Create notification
            if (targetUserId && validated) {
                const monthName = new Date(year, month).toLocaleDateString('es-ES', { month: 'long' });
                const message = `Tu factura de ${monthName} ${year} ha sido validada y está en proceso de pago.`;

                await client.query(
                    `INSERT INTO notifications (user_id, message, type) VALUES ($1, $2, 'success')`,
                    [targetUserId, message]
                );
            }

            await client.query('COMMIT');
            res.json({ message: 'Estado de factura actualizado y terapeuta notificado' });

        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('Error validating invoice:', error);
        res.status(500).json({ message: 'Error validating invoice' });
    }
};



/**
 * Get unreviewed payment summary for a therapist (Admin only)
 * Returns totals by payment type for sessions not yet reviewed by admin
 */
exports.getReviewSummary = async (req, res) => {
    try {
        const { role } = req.user;
        const { therapistId, startDate, endDate } = req.query;

        if (role !== 'admin') {
            return res.status(403).json({ message: 'Solo el administrador puede ver el resumen de revisión.' });
        }

        if (!therapistId) {
            return res.status(400).json({ message: 'therapistId requerido' });
        }

        const result = await pool.query(
            `SELECT payment_type, amount, modified_price, original_price
             FROM session_payments
             WHERE therapist_id = $1 AND payment_type IN ('transfer', 'cash') AND reviewed_at IS NULL
                AND ($2::date IS NULL OR session_date >= $2)
                AND ($3::date IS NULL OR session_date <= $3)`,
            [therapistId, startDate || null, endDate || null]
        );
        const summary = {
            cash: { count: 0, amount: 0, unknownCount: 0 },
            transfer: { count: 0, amount: 0, unknownCount: 0 }
        };
        for (const payment of result.rows) {
            const bucket = summary[payment.payment_type];
            const amount = getCollectedAmount(payment);
            bucket.count++;
            if (getRecordedPaymentAmount(payment) == null) bucket.unknownCount++;
            if (amount != null) bucket.amount += amount;
        }

        res.json({ summary, therapistId });

    } catch (error) {
        console.error('Error getting review summary:', error);
        res.status(500).json({ message: 'Error getting review summary' });
    }
};

/**
 * Mark sessions as reviewed by admin
 * For cash: verifies amount matches before marking
 * For transfer: just marks as reviewed
 */
exports.reviewPayments = async (req, res) => {
    try {
        const { role, id: adminId } = req.user;
        const { therapistId, paymentType, confirmedAmount, startDate, endDate, eventIds } = req.body;

        if (role !== 'admin') {
            return res.status(403).json({ message: 'Solo el administrador puede marcar revisiones.' });
        }

        if (!therapistId || !paymentType) {
            return res.status(400).json({ message: 'therapistId y paymentType requeridos' });
        }

        if (!['cash', 'transfer'].includes(paymentType)) {
            return res.status(400).json({ message: 'paymentType debe ser "cash" o "transfer"' });
        }

        // Build query conditions
        let query = `
            SELECT 
                sp.id, sp.event_id, sp.payment_type, sp.amount, sp.modified_price, sp.original_price
            FROM session_payments sp
            WHERE sp.therapist_id = $1
              AND sp.payment_type = $2
              AND sp.reviewed_at IS NULL
        `;

        const params = [therapistId, paymentType];
        let paramIdx = 3;

        if (eventIds && Array.isArray(eventIds) && eventIds.length > 0) {
            query += ` AND sp.event_id = ANY($${paramIdx})`;
            params.push(eventIds);
            paramIdx++;
        } else {
            // Only use date filters if specific IDs are not provided (legacy behavior)
            if (startDate) {
                query += ` AND sp.session_date >= $${paramIdx}`;
                params.push(startDate);
                paramIdx++;
            }
            if (endDate) {
                query += ` AND sp.session_date <= $${paramIdx}`;
                params.push(endDate);
                paramIdx++;
            }
        }

        const unreviewedResult = await pool.query(query, params);

        const sessions = unreviewedResult.rows;
        const amounts = sessions.map(getCollectedAmount);
        if (paymentType === 'cash' && amounts.includes(null)) {
            throw new BillingError(409, 'Hay pagos en efectivo sin un importe registrado.');
        }
        const expectedTotal = amounts.reduce((sum, amount) => sum + Math.round((amount ?? 0) * 100), 0) / 100;

        // For cash, verify the amount matches
        if (paymentType === 'cash') {
            if (confirmedAmount === undefined || confirmedAmount === null) {
                return res.status(400).json({
                    message: 'Para efectivo, debes confirmar la cantidad recogida.',
                    expectedAmount: expectedTotal
                });
            }

            const confirmed = Number(confirmedAmount);
            if (!Number.isFinite(confirmed) || Math.round(confirmed * 100) !== Math.round(expectedTotal * 100)) {
                return res.status(400).json({
                    message: `La cantidad confirmada (${confirmed}€) no coincide con el total esperado (${expectedTotal}€). Revisa las sesiones o ajusta la cantidad.`,
                    expectedAmount: expectedTotal,
                    confirmedAmount: confirmed
                });
            }
        }

        // Mark all matching sessions as reviewed
        const sessionIds = sessions.map(s => s.id);
        if (sessionIds.length > 0) {
            await pool.query(`
                UPDATE session_payments 
                SET reviewed_at = NOW(), reviewed_by = $1
                WHERE id = ANY($2)
            `, [adminId, sessionIds]);
        }

        res.json({
            success: true,
            reviewedCount: sessionIds.length,
            reviewedAmount: expectedTotal,
            paymentType
        });

    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron revisar los cobros.');
    }
};

/**
 * Toggle review status for a single session
 */
exports.toggleReviewStatus = async (req, res) => {
    try {
        const { id } = req.user; // Admin ID
        const { eventId, reviewed } = req.body;
        console.log('Toggling review:', { eventId, reviewed, adminId: id });

        if (!eventId) {
            return res.status(400).json({ message: 'Event ID is required' });
        }

        if (reviewed) {
            // Mark as reviewed
            await pool.query(`
                UPDATE session_payments 
                SET reviewed_at = NOW(), reviewed_by = $1
                WHERE event_id = $2
            `, [id, eventId]);
        } else {
            // Unmark (remove review)
            await pool.query(`
                UPDATE session_payments 
                SET reviewed_at = NULL, reviewed_by = NULL
                WHERE event_id = $1
            `, [eventId]);
        }

        res.json({ success: true, reviewed });
    } catch (error) {
        console.error('Toggle review error:', error);
        res.status(500).json({ message: 'Error toggling review status' });
    }
};

/**
 * Get all invoice submissions for admin dashboard and expenses tab
 */
exports.getInvoiceSubmissions = async (req, res) => {
    try {
        const { year, month, therapistId } = req.query;

        let query = `
            SELECT i.*, t.full_name as therapist_name, t.calendar_color_id as therapist_color_id,
                CASE WHEN n.differs_from_usual THEN json_build_object(
                    'usualTherapistPercentage', n.usual_therapist_percentage,
                    'usualSource', n.usual_source,
                    'newTherapistPercentage', n.new_therapist_percentage,
                    'usualCenterAmount', n.usual_center_amount,
                    'newCenterAmount', n.new_center_amount,
                    'centerDifference', n.center_difference
                ) END AS percentage_notice
            FROM invoice_submissions i
            LEFT JOIN therapists t ON i.therapist_id = t.id
            LEFT JOIN invoice_percentage_notices n ON n.invoice_id = i.id
            WHERE 1=1
        `;
        const params = [];
        let paramIdx = 1;

        if (year) {
            query += ` AND i.year = $${paramIdx}`;
            params.push(year);
            paramIdx++;
        }

        if (month !== undefined && month !== null && month !== '') {
            query += ` AND i.month = $${paramIdx}`;
            params.push(month);
            paramIdx++;
        }

        if (therapistId) {
            query += ` AND i.therapist_id = $${paramIdx}`;
            params.push(therapistId);
            paramIdx++;
        }

        query += ` ORDER BY i.submitted_at DESC`;

        const result = await pool.query(query, params);

        res.json({
            success: true,
            submissions: result.rows
        });
    } catch (error) {
        console.error('Error fetching invoice submissions:', error);
        res.status(500).json({ success: false, message: 'Error al obtener facturas' });
    }
};


/**
 * Revoke (delete) an invoice submission
 * Supports either { id } (from BillingDashboard) or { therapistId, month, year } (from ExpensesTab)
 * Also sends a notification to the therapist.
 */
exports.revokeInvoiceSubmission = async (req, res) => {
    const { id, therapistId, month, year, reason } = req.body || {};
    const hasId = id !== undefined && id !== null && id !== '';
    const hasTherapistId = therapistId !== undefined && therapistId !== null && therapistId !== '';
    const hasMonth = month !== undefined && month !== null && month !== '';
    const hasYear = year !== undefined && year !== null && year !== '';

    if (!hasId && !(hasTherapistId && hasMonth && hasYear)) {
        return res.status(400).json({ success: false, message: 'Se requiere ID o (therapistId, month, year)' });
    }

    let client;
    let transactionStarted = false;

    try {
        client = await pool.getClient();
        await client.query('BEGIN');
        transactionStarted = true;

        let deleteResult;
        if (hasId) {
            deleteResult = await client.query(
                `DELETE FROM invoice_submissions
                 WHERE id = $1 AND validated IS NOT TRUE AND payment_date IS NULL
                 RETURNING id, therapist_id, month, year`,
                [id]
            );
        } else {
            deleteResult = await client.query(
                `DELETE FROM invoice_submissions
                 WHERE therapist_id = $1 AND month = $2 AND year = $3
                    AND validated IS NOT TRUE AND payment_date IS NULL
                 RETURNING id, therapist_id, month, year`,
                [therapistId, month, year]
            );
        }

        const submission = deleteResult.rows[0];
        if (!submission) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.status(404).json({ success: false, message: 'Factura no encontrada' });
        }

        const targetTherapistId = submission.therapist_id;
        const targetMonth = submission.month;
        const targetYear = submission.year;
        await closePercentageNotice(client, submission.id, req.user?.id ?? null);

        // Send notification to therapist if user exists
        if (targetTherapistId !== null && targetTherapistId !== undefined) {
            const userRes = await client.query('SELECT id FROM users WHERE therapist_id = $1', [targetTherapistId]);
            const targetUserId = userRes.rows[0]?.id;
            if (targetUserId) {
                const monthName = new Date(targetYear, targetMonth).toLocaleDateString('es-ES', { month: 'long' });
                const baseMsg = `Tu factura de ${monthName} ${targetYear} ha sido revocada por el administrador. Por favor, revísala y vuélvela a presentar.`;
                const fullMsg = reason ? `${baseMsg} Motivo: ${reason}` : baseMsg;

                await client.query(
                    `INSERT INTO notifications (user_id, message, type) VALUES ($1, $2, 'warning')`,
                    [targetUserId, fullMsg]
                );
            }
        }

        await client.query('COMMIT');
        transactionStarted = false;
        return res.json({ success: true, message: 'Factura devuelta (eliminada) correctamente' });
    } catch (error) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Error rolling back invoice revocation:', rollbackError);
            }
            transactionStarted = false;
        }
        console.error('Error revoking invoice:', error);
        if (!res.headersSent) {
            return res.status(500).json({ success: false, message: 'Error al devolver factura' });
        }
    } finally {
        if (client) {
            try {
                client.release();
            } catch (releaseError) {
                console.error('Error releasing invoice revocation client:', releaseError);
            }
        }
    }
};

/**
 * Get details for invoice PDF generation (Admin)
 * Reconstructs the session list and therapist data
 */
exports.getInvoiceDetails = async (req, res) => {
    try {
        const { therapistId } = req.query;
        if (!therapistId) throw new BillingError(400, 'Se requiere un terapeuta.');
        const period = parsePeriod(req.query.year, req.query.month);
        const submission = await pool.query(
            'SELECT invoice_snapshot FROM invoice_submissions WHERE therapist_id = $1 AND month = $2 AND year = $3',
            [therapistId, period.month, period.year]
        );
        if (!submission.rowCount) throw new BillingError(404, 'Factura no encontrada.');
        const snapshot = submission.rows[0].invoice_snapshot;
        if (snapshot?.financial && Array.isArray(snapshot.sessions)) {
            return res.json({ therapistData: {}, sessions: snapshot.sessions, snapshot });
        }

        const billingData = await pool.query(
            'SELECT * FROM therapist_billing_data WHERE therapist_id = $1', [therapistId]
        );
        const therapistData = billingData.rows[0] || {};
        if (!therapistData.full_name) {
            const therapist = (await getAllTherapists()).find(item => String(item.id) === String(therapistId));
            therapistData.full_name = therapist?.full_name;
        }
        const events = await loadCalendarMonth(therapistId, period);
        const sessions = mergePayments(events, await loadPayments(pool, events))
            .filter(session => session.price > 0 && session.paymentStatus !== 'cancelled');
        return res.json({ therapistData, sessions, snapshot });
    } catch (error) {
        return respondBillingError(res, error, 'No se pudieron cargar los detalles de la factura.');
    }
};
