// Percentages are chosen freely by each collaborator in the pre-invoice. This module
// only compares the chosen one with the usual one, leaves a trace and warns the
// administrators; it never blocks a submission nor changes economic conditions.

// Percentage the pre-invoice starts with; the centre keeps the complement.
const INITIAL_THERAPIST_PERCENTAGE = 60;

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const cents = value => Math.round(value * 100);
const euros = value => new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const percent = value => `${Number(value).toLocaleString('es-ES')} %`;

/** Usual percentage: the one of the latest validated invoice, else the initial one. */
async function findUsualPercentage(client, therapistId) {
    const { rows } = await client.query(
        `SELECT id, center_percentage FROM invoice_submissions
         WHERE therapist_id = $1 AND validated IS TRUE AND center_percentage IS NOT NULL
         ORDER BY year DESC, month DESC, id DESC LIMIT 1`,
        [therapistId]
    );
    return rows[0]
        ? { percentage: 100 - Number(rows[0].center_percentage), source: 'validated_invoice', invoiceId: rows[0].id }
        : { percentage: INITIAL_THERAPIST_PERCENTAGE, source: 'initial', invoiceId: null };
}

function comparePercentages({ subtotal, centerPercentage, centerAmount }, usual) {
    const therapistPercentage = 100 - centerPercentage;
    const usualCenterAmount = Math.round(cents(subtotal) * (100 - usual.percentage) / 100) / 100;
    return {
        initialTherapistPercentage: INITIAL_THERAPIST_PERCENTAGE,
        usualTherapistPercentage: usual.percentage,
        usualSource: usual.source,
        referenceInvoiceId: usual.invoiceId,
        newTherapistPercentage: therapistPercentage,
        differsFromUsual: therapistPercentage !== usual.percentage,
        differsFromInitial: therapistPercentage !== INITIAL_THERAPIST_PERCENTAGE,
        subtotal,
        usualCenterAmount,
        newCenterAmount: centerAmount,
        centerDifference: (cents(centerAmount) - cents(usualCenterAmount)) / 100
    };
}

function noticeMessage(comparison, { therapistName, month, year }) {
    const reference = comparison.usualSource === 'initial' ? 'referencia inicial' : 'habitual';
    const { centerDifference: difference } = comparison;
    const effect = difference === 0
        ? 'El centro percibe el mismo importe.'
        : `El centro percibe ${euros(Math.abs(difference))} € ${difference < 0 ? 'menos' : 'más'} `
            + `(${euros(comparison.newCenterAmount)} € en lugar de ${euros(comparison.usualCenterAmount)} €).`;
    return `Cambio de porcentaje en la factura de ${therapistName}, ${MONTHS[month]} ${year}: `
        + `${reference} ${percent(comparison.usualTherapistPercentage)} → nuevo ${percent(comparison.newTherapistPercentage)} para terapeuta. ${effect}`;
}

/**
 * Call inside the submission transaction, after inserting the invoice. Only a
 * submission writes here, so reloading or consulting a pre-invoice cannot duplicate it.
 */
async function recordPercentageNotice(client, { invoiceId, therapistId, therapistName, month, year, userId, totals, usual }) {
    const comparison = comparePercentages(totals, usual);
    if (!comparison.differsFromUsual && !comparison.differsFromInitial) return null;

    await client.query(
        `INSERT INTO invoice_percentage_notices
            (invoice_id, therapist_id, month, year, submitted_by, initial_therapist_percentage,
             usual_therapist_percentage, usual_source, reference_invoice_id, new_therapist_percentage,
             differs_from_usual, subtotal, usual_center_amount, new_center_amount, center_difference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [invoiceId, therapistId, month, year, userId, comparison.initialTherapistPercentage,
            comparison.usualTherapistPercentage, comparison.usualSource, comparison.referenceInvoiceId,
            comparison.newTherapistPercentage, comparison.differsFromUsual, comparison.subtotal,
            comparison.usualCenterAmount, comparison.newCenterAmount, comparison.centerDifference]
    );

    if (comparison.differsFromUsual) {
        await client.query(
            `INSERT INTO notifications (user_id, message, type, invoice_id)
             SELECT u.id, $1, 'warning', $2
             FROM users u LEFT JOIN roles r ON r.id = u.role_id
             WHERE (u.role = 'admin' OR r.name = 'admin') AND u.is_active IS NOT FALSE`,
            [noticeMessage(comparison, { therapistName, month, year }), invoiceId]
        );
    }
    return comparison;
}

/** A returned invoice keeps its trace; its warning stops counting as pending. */
async function closePercentageNotice(client, invoiceId, userId) {
    await client.query(
        'UPDATE invoice_percentage_notices SET revoked_at = NOW(), revoked_by = $2 WHERE invoice_id = $1',
        [invoiceId, userId]
    );
    await client.query('UPDATE notifications SET is_read = TRUE WHERE invoice_id = $1', [invoiceId]);
}

module.exports = {
    INITIAL_THERAPIST_PERCENTAGE, closePercentageNotice, comparePercentages,
    findUsualPercentage, noticeMessage, recordPercentageNotice
};
