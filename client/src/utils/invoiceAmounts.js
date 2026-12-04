export const calculateInvoiceAmounts = (sessions, centerPercentage, irpfPercentage, vatTreatment) => {
    const subtotal = sessions.reduce((sum, session) => sum + Math.round(Number(session.price) * 100), 0);
    const centerAmount = Math.round(subtotal * centerPercentage / 100);
    const baseDisponible = subtotal - centerAmount;
    const vatPercentage = vatTreatment === 'STANDARD' ? 21 : 0;
    const vatAmount = Math.round(baseDisponible * vatPercentage / 100);
    const irpfAmount = Math.round(baseDisponible * irpfPercentage / 100);

    return {
        subtotal: subtotal / 100,
        centerPercentage,
        centerAmount: centerAmount / 100,
        baseDisponible: baseDisponible / 100,
        irpfPercentage,
        irpfAmount: irpfAmount / 100,
        vatPercentage,
        vatAmount: vatAmount / 100,
        totalAmount: (baseDisponible + vatAmount - irpfAmount) / 100
    };
};
