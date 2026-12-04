function storedAmount(value) {
    return value == null ? null : Number(value);
}

function getCollectedAmount(payment) {
    if (!['cash', 'transfer', 'bizum'].includes(payment?.payment_type)) return null;
    return storedAmount(payment.amount ?? payment.modified_price ?? payment.original_price);
}

function getRecordedPaymentAmount(payment) {
    if (!['cash', 'transfer', 'bizum'].includes(payment?.payment_type)) return null;
    return storedAmount(payment.amount);
}

function applyBillingPrice(session, payment) {
    const tariff = session.price;
    const modified = storedAmount(payment?.billing_price_override ??
        (payment?.billing_use_tariff ? null : payment?.modified_price));
    const paid = ['cash', 'transfer', 'bizum'].includes(payment?.payment_type);
    const recorded = payment?.billing_use_tariff
        ? (paid ? storedAmount(payment.billing_frozen_price) : null) ?? tariff
        : storedAmount(payment?.original_price ?? payment?.stored_session_price) ?? tariff;
    const collected = getCollectedAmount(payment);

    return {
        ...session,
        tariffPrice: tariff,
        originalPrice: recorded,
        modifiedPrice: modified,
        price: session.isLibre ? 0 : modified ?? recorded,
        ...(collected == null ? {} : { paidAmount: collected }),
        paymentStatus: payment?.payment_type ?? 'pending',
        paidAt: payment?.marked_at ?? null,
        markedAt: payment?.marked_at ?? null,
        paymentDate: payment?.payment_date ?? null,
        reviewedAt: payment?.reviewed_at ?? null
    };
}

function calculateInvoiceAmounts(sessions, centerPercentage, irpfPercentage, vatTreatment) {
    const subtotal = sessions.reduce((sum, session) => sum + Math.round(session.price * 100), 0);
    const center = Math.round(subtotal * centerPercentage / 100);
    const base = subtotal - center;
    const irpf = Math.round(base * irpfPercentage / 100);
    const vatPercentage = vatTreatment === 'STANDARD' ? 21 : 0;
    const vat = Math.round(base * vatPercentage / 100);

    return {
        subtotal: subtotal / 100,
        centerPercentage,
        centerAmount: center / 100,
        baseDisponible: base / 100,
        irpfPercentage,
        irpfAmount: irpf / 100,
        vatTreatment,
        vatPercentage,
        vatAmount: vat / 100,
        vatExemptionReason: vatTreatment === 'EXEMPT'
            ? 'Operación exenta de IVA conforme al artículo 20.Uno.3.º de la Ley 37/1992, de 28 de diciembre, del Impuesto sobre el Valor Añadido.'
            : null,
        totalAmount: (base + vat - irpf) / 100
    };
}

module.exports = {
    applyBillingPrice, calculateInvoiceAmounts, getCollectedAmount, getRecordedPaymentAmount
};
