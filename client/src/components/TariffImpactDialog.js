import React, { useEffect, useId, useRef, useState } from 'react';
import './TariffAdmin.css';

const formatDay = (date) => date.split('-').reverse().join('/');
const formatAmount = (value) => value == null ? 'Sin tarifa' : `${value} €`;

const TariffImpactDialog = ({ impact, saving, onConfirm, onCancel }) => {
    const dialog = useRef(null);
    const titleId = useId();

    useEffect(() => {
        const element = dialog.current;
        if (element.showModal) element.showModal();
        else element.setAttribute('open', '');
    }, []);

    return (
        <dialog
            ref={dialog}
            className="tariff-impact"
            aria-labelledby={titleId}
            onCancel={(event) => { event.preventDefault(); if (!saving) onCancel(); }}
        >
            <h3 id={titleId}>Impacto del cambio retroactivo</h3>
            <p>
                Desde el {formatDay(impact.from)} cambia el precio de <strong>{impact.changedCount}</strong>{' '}
                {impact.changedCount === 1 ? 'sesión pendiente' : 'sesiones pendientes'} de facturar.
                Diferencia total: <strong>{impact.difference > 0 ? '+' : ''}{impact.difference} €</strong>.
            </p>
            <ul>
                <li>Sesiones con precio personalizado, registrado o cobrado que se conservan: {impact.protectedCount}</li>
                <li>Sesiones en facturas emitidas que se conservan: {impact.invoicedCount}</li>
                {impact.unresolvedCount > 0 && <li><strong>Sesiones que quedarían sin tarifa: {impact.unresolvedCount}</strong></li>}
                <li>Revisadas las sesiones de Calendar hasta el {formatDay(impact.until)}.</li>
            </ul>
            {impact.changed.length > 0 && (
                <div className="tariff-table-scroll">
                    <table className="tariff-table">
                        <thead>
                            <tr><th>Fecha</th><th>Hora</th><th>Colaboración</th><th>Duración</th><th>Antes</th><th>Después</th></tr>
                        </thead>
                        <tbody>
                            {impact.changed.map(session => (
                                <tr key={session.id}>
                                    <td>{formatDay(session.date)}</td>
                                    <td>{session.startTime}</td>
                                    <td>{session.therapistName}</td>
                                    <td>{session.durationMinutes} min</td>
                                    <td>{formatAmount(session.oldPrice)}</td>
                                    <td>{formatAmount(session.newPrice)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <div className="tariff-actions">
                <button type="button" className="btn btn-secondary btn-small" onClick={onCancel} disabled={saving}>Cancelar</button>
                <button type="button" className="btn btn-primary btn-small" onClick={onConfirm} disabled={saving}>
                    {saving ? 'Guardando…' : 'Confirmar cambio retroactivo'}
                </button>
            </div>
        </dialog>
    );
};

// Runs a tariff change. When the server asks for a review of a retroactive
// change, shows its impact and repeats the request once it is confirmed.
export const useReviewedSave = (onError) => {
    const [pending, setPending] = useState(null);
    const [saving, setSaving] = useState(false);

    const run = async (request, onSaved, token) => {
        setSaving(true);
        try {
            await request(token ? { impact_token: token } : {});
            setPending(null);
            await onSaved();
        } catch (error) {
            const impact = error.response?.status === 409 && error.response.data?.impact;
            if (impact) {
                setPending({ impact, request, onSaved });
            } else {
                setPending(null);
                onError(error.response?.data?.message || 'No se pudo guardar el cambio de tarifa');
            }
        } finally {
            setSaving(false);
        }
    };

    const dialog = pending && (
        <TariffImpactDialog
            key={pending.impact.token}
            impact={pending.impact}
            saving={saving}
            onCancel={() => setPending(null)}
            onConfirm={() => run(pending.request, pending.onSaved, pending.impact.token)}
        />
    );

    return [run, dialog];
};

export default TariffImpactDialog;
