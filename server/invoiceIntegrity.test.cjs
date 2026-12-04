'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { auditInvoices, extendBaseline } = require('./test-fixtures/invoice-integrity');

const REASON = 'motivo de exención';
const legacy = {
    id: 12, therapist_id: 1, month: 3, year: 2026, submitted_at: '1.5', subtotal: '110.00',
    center_percentage: '40.00', center_amount: '44.00', irpf_percentage: '15.00', irpf_amount: '9.90',
    total_amount: '56.10', iva_percentage: 0, iva_amount: '0.00', vat_treatment: null,
    vat_exemption_reason: null, invoice_snapshot: null, excluded_session_ids: [], validated: true, paid: false
};
const issued = (id, extra = {}) => ({
    ...legacy, id, validated: false, vat_treatment: 'EXEMPT', vat_exemption_reason: REASON,
    invoice_snapshot: {
        version: 2, sessions: [{ price: 55 }, { price: 55 }],
        financial: { vatTreatment: 'EXEMPT', subtotal: 110, totalAmount: 56.1 }
    },
    ...extra
});
const rows = [legacy, issued(90)];
const baseline = extendBaseline({ invoices: {} }, rows);
const audit = (current, reference = baseline) => auditInvoices(current, reference, REASON);

test('an unchanged history passes and keeps passing as invoices are added or validated', () => {
    assert.deepEqual(audit(rows), []);
    assert.deepEqual(audit([legacy, { ...issued(90), validated: true, paid: true }, issued(91), issued(92)]), []);
});

test('any change to an issued invoice is reported', () => {
    for (const change of [{ total_amount: '56.11' }, { center_percentage: '35.00' }, { invoice_number: 'X' },
        { excluded_session_ids: ['a'] }, { submitted_at: '2.5' }, { therapist_id: 2 }]) {
        assert.match(audit([{ ...legacy, ...change }, issued(90)]).join(), /factura 12: su contenido ha cambiado/);
    }
});

test('backfilling a historical invoice is reported', () => {
    assert.match(audit([{ ...legacy, vat_treatment: 'EXEMPT' }, issued(90)]).join(), /factura histórica 12/);
});

test('deletions need a recorded return and settled invoices never qualify', () => {
    assert.match(audit([legacy]).join(), /factura 90: ha desaparecido/);
    assert.deepEqual(audit([legacy], { ...baseline, returned: { 90: 'devuelta' } }), []);
    assert.match(audit([issued(90)], { ...baseline, returned: { 12: 'devuelta' } }).join(), /validada o pagada/);
});

test('new invoices must be complete, consistent and not back-dated', () => {
    assert.match(audit([...rows, issued(91, { total_amount: '99.00' })]).join(), /factura 91: el total difiere/);
    assert.match(audit([...rows, issued(91, { invoice_snapshot: null })]).join(), /sin snapshot completo/);
    assert.match(audit([legacy, issued(86), issued(90)]).join(), /factura 86: ha aparecido/);
});

test('extending the baseline never replaces a fingerprint', () => {
    const altered = extendBaseline(baseline, [{ ...legacy, total_amount: '1.00' }]);
    assert.equal(altered.invoices[12].hash, baseline.invoices[12].hash);
});
