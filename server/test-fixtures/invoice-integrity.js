'use strict';
// Read-only integrity audit of issued invoices. It does not depend on how many invoices
// exist: every invoice recorded in the baseline must stay as it was, and every newer one
// must be a complete, consistent snapshot invoice.

const { createHash } = require('node:crypto');

// Last invoice issued before snapshots existed. A historical fact, not a count.
const LAST_LEGACY_ID = 84;

// validated and payment_date are left out: the administration changes them legitimately.
const FIELDS = ['therapist_id', 'month', 'year', 'submitted_at', 'subtotal', 'center_percentage',
    'center_amount', 'irpf_percentage', 'irpf_amount', 'total_amount', 'invoice_number',
    'excluded_session_ids', 'iva_percentage', 'iva_amount', 'vat_treatment', 'vat_exemption_reason',
    'invoice_snapshot'];

const QUERY = `SELECT id, validated, payment_date IS NOT NULL AS paid,
        ${FIELDS.map(field => (field === 'submitted_at'
        ? 'extract(epoch FROM submitted_at)::text AS submitted_at' : field)).join(', ')}
    FROM invoice_submissions ORDER BY id`;

const fingerprint = row => createHash('sha256')
    .update(JSON.stringify(FIELDS.map(field => row[field] ?? null))).digest('hex');

const cents = value => Math.round(Number(value) * 100);
const settled = row => row.validated === true || row.paid === true;

function checkSnapshotInvoice(row, exemptionReason) {
    const problems = [];
    const check = (ok, text) => { if (!ok) problems.push(`factura ${row.id}: ${text}`); };
    const snapshot = row.invoice_snapshot;
    if (!snapshot?.financial || !Array.isArray(snapshot.sessions)) {
        return [`factura ${row.id}: sin snapshot completo`];
    }
    const near = (a, b) => Math.abs(a - b) <= 1;
    const subtotal = cents(row.subtotal);
    const base = subtotal - cents(row.center_amount);
    const exempt = row.vat_treatment === 'EXEMPT';

    check(['EXEMPT', 'STANDARD'].includes(row.vat_treatment), 'tratamiento de IVA ausente o desconocido');
    check(snapshot.financial.vatTreatment === row.vat_treatment, 'el tratamiento de IVA difiere del snapshot');
    check(Number(row.iva_percentage) === (exempt ? 0 : 21), 'porcentaje de IVA incoherente');
    check((row.vat_exemption_reason ?? null) === (exempt ? exemptionReason : null), 'texto de exención incoherente');
    check(snapshot.sessions.reduce((sum, item) => sum + cents(item.price ?? 0), 0) === subtotal,
        'las sesiones del snapshot no suman el subtotal');
    check(cents(snapshot.financial.subtotal) === subtotal, 'el subtotal difiere del snapshot');
    check(cents(snapshot.financial.totalAmount) === cents(row.total_amount), 'el total difiere del snapshot');
    check(near(cents(row.center_amount), subtotal * Number(row.center_percentage) / 100), 'importe del centro incoherente');
    check(near(cents(row.irpf_amount), base * Number(row.irpf_percentage) / 100), 'IRPF incoherente');
    check(near(cents(row.iva_amount), base * Number(row.iva_percentage) / 100), 'importe de IVA incoherente');
    check(near(cents(row.total_amount), base + cents(row.iva_amount) - cents(row.irpf_amount)), 'total incoherente');
    return problems;
}

/** No backfill: invoices older than snapshots keep no snapshot and no VAT treatment. */
const backfilled = rows => rows
    .filter(row => row.id <= LAST_LEGACY_ID && (row.vat_treatment != null || row.invoice_snapshot != null))
    .map(row => `factura histórica ${row.id}: se le añadió tratamiento de IVA o snapshot`);

function auditInvoices(rows, baseline, exemptionReason) {
    const present = new Map(rows.map(row => [String(row.id), row]));
    const known = Object.entries(baseline.invoices);
    const returned = baseline.returned || {};
    const highest = Math.max(0, ...known.map(([id]) => Number(id)));
    const problems = backfilled(rows);

    for (const [id, entry] of known) {
        const row = present.get(id);
        if (!row) {
            // A deletion is only accepted when a person recorded the return, never for a settled invoice.
            if (entry.settled) problems.push(`factura ${id}: estaba validada o pagada y ha desaparecido`);
            else if (!returned[id]) problems.push(`factura ${id}: ha desaparecido sin devolución registrada`);
        } else if (fingerprint(row) !== entry.hash) {
            problems.push(`factura ${id}: su contenido ha cambiado desde la referencia`);
        }
    }
    for (const row of rows) {
        if (!baseline.invoices[row.id] && row.id <= highest) {
            problems.push(`factura ${row.id}: ha aparecido con un identificador anterior a la referencia`);
        }
        if (row.id > LAST_LEGACY_ID) problems.push(...checkSnapshotInvoice(row, exemptionReason));
    }
    return problems;
}

/** Adds new invoices to the baseline. Existing fingerprints are never replaced. */
function extendBaseline(baseline, rows) {
    const invoices = { ...baseline.invoices };
    for (const row of rows) {
        const entry = invoices[row.id];
        if (!entry) invoices[row.id] = { hash: fingerprint(row), settled: settled(row) };
        else if (settled(row)) invoices[row.id] = { ...entry, settled: true };
    }
    return { ...baseline, invoices };
}

module.exports = { LAST_LEGACY_ID, QUERY, auditInvoices, backfilled, extendBaseline, fingerprint };
