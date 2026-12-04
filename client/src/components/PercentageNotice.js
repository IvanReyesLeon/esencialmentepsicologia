import React from 'react';
import './PercentageNotice.css';

const euros = value => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(value);

/** Warning kept with an invoice submitted with a percentage other than the usual one. */
const PercentageNotice = ({ notice, therapistName, period }) => {
    if (!notice) return null;
    const difference = Number(notice.centerDifference);
    const reference = notice.usualSource === 'initial' ? 'Referencia inicial' : 'Porcentaje habitual';

    return (
        <div className="percentage-notice" role="note">
            <strong>⚠️ Porcentaje distinto: {therapistName}, {period}</strong>
            <span>
                {reference}: {Number(notice.usualTherapistPercentage)} % terapeuta
                → nuevo: {Number(notice.newTherapistPercentage)} % terapeuta
            </span>
            <span>
                {difference === 0
                    ? 'El centro percibe el mismo importe.'
                    : `El centro percibe ${euros(Math.abs(difference))} ${difference < 0 ? 'menos' : 'más'}: ${euros(notice.newCenterAmount)} en lugar de ${euros(notice.usualCenterAmount)}.`}
            </span>
        </div>
    );
};

export default PercentageNotice;
