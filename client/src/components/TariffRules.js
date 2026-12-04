import React, { useCallback, useEffect, useState } from 'react';
import { pricingAPI } from '../services/api';
import { useReviewedSave } from './TariffImpactDialog';
import './TariffAdmin.css';

const formatDay = (date) => date === '0001-01-01' ? 'Desde el inicio' : date.split('-').reverse().join('/');
const describeRule = (rule) => rule.pricing_id == null
    ? 'Sin tarifa: revisar a mano'
    : `${rule.pricing_name} · ${Number(rule.price)} €${rule.is_active && rule.tariff_duration === rule.duration ? '' : ' (no aplicable: revisar)'}`;

const describeValue = (entry, value, ruleTariff) => {
    if (!value) return '—';
    if (entry.kind === 'rule') return value.pricingId == null ? 'Sin tarifa' : ruleTariff;
    if (entry.kind === 'visibility') return value.isPublic ? 'Pública' : 'Interna';
    return `${value.price} € · ${value.duration} min${value.isActive ? '' : ' · inactiva'}`;
};

const KINDS = { rate: 'Tarifa', rule: 'Regla', visibility: 'Visibilidad' };

const TariffRules = ({ pricing, today, onRefresh, onMessage }) => {
    const [rules, setRules] = useState([]);
    const [history, setHistory] = useState([]);
    const [loadError, setLoadError] = useState('');
    const [form, setForm] = useState({ duration: '', pricing_id: '', effective_from: today });
    const [save, impactDialog] = useReviewedSave((message) => onMessage(message, 'error'));

    const load = useCallback(async () => {
        try {
            const [rulesRes, historyRes] = await Promise.all([pricingAPI.getRules(), pricingAPI.getHistory()]);
            setRules(rulesRes.data);
            setHistory(historyRes.data);
            setLoadError('');
        } catch {
            setLoadError('No se pudieron cargar las reglas y el historial de tarifas.');
        }
    }, []);

    useEffect(() => { load(); }, [load, pricing]);

    const durations = [...new Set(rules.map(rule => rule.duration))];
    const options = pricing.filter(item => Number(item.duration) === Number(form.duration));

    const submit = (event) => {
        event.preventDefault();
        const data = {
            duration: Number(form.duration),
            pricing_id: form.pricing_id === '' ? null : Number(form.pricing_id),
            effective_from: form.effective_from
        };
        save(
            (confirmation) => pricingAPI.saveRule({ ...data, ...confirmation }),
            async () => {
                setForm({ duration: '', pricing_id: '', effective_from: today });
                await load();
                await onRefresh();
                onMessage('✓ Regla guardada', 'success');
            }
        );
    };

    return (
        <>
            {impactDialog}
            {loadError && <p role="alert">{loadError}</p>}

            <section className="pricing-card tariff-section" aria-labelledby="tariff-rules-title">
                <h3 id="tariff-rules-title">Sesiones sin servicio identificado en Calendar</h3>
                <p>Cuando el evento no nombra el servicio, la tarifa se asigna por su duración. El importe es el de la tarifa elegida en la fecha de cada sesión.</p>
                <div className="tariff-table-scroll">
                    <table className="tariff-table">
                        <thead><tr><th>Duración</th><th>Tarifa asignada</th><th>Vigencia</th><th></th></tr></thead>
                        <tbody>
                            {durations.flatMap(duration => rules
                                .filter(rule => rule.duration === duration && (rule.in_force || rule.effective_from > today))
                                .map(rule => (
                                    <tr key={`${rule.duration}-${rule.effective_from}`}>
                                        <td>{rule.duration} min</td>
                                        <td>{describeRule(rule)}</td>
                                        <td>{rule.in_force ? 'En vigor' : `Programada ${formatDay(rule.effective_from)}`}</td>
                                        <td>
                                            <button
                                                type="button"
                                                className="btn btn-small btn-secondary"
                                                aria-label={`Cambiar regla de ${rule.duration} minutos`}
                                                onClick={() => setForm({
                                                    duration: String(rule.duration),
                                                    pricing_id: rule.pricing_id == null ? '' : String(rule.pricing_id),
                                                    effective_from: today
                                                })}
                                            >
                                                Cambiar
                                            </button>
                                        </td>
                                    </tr>
                                )))}
                        </tbody>
                    </table>
                </div>
                <form className="tariff-rule-form" onSubmit={submit}>
                    <label>
                        Duración de la regla (min)
                        <input type="number" min="1" max="1440" required value={form.duration}
                            onChange={(e) => setForm({ ...form, duration: e.target.value, pricing_id: '' })} />
                    </label>
                    <label>
                        Tarifa asignada
                        <select value={form.pricing_id} onChange={(e) => setForm({ ...form, pricing_id: e.target.value })}>
                            <option value="">Sin tarifa: revisar a mano</option>
                            {options.map(item => (
                                <option key={item.id} value={item.id}>
                                    {item.name || item.session_type_display_name} · {Number(item.price)} €{item.is_public ? '' : ' · interna'}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        Vigencia de la regla
                        <input type="date" required value={form.effective_from}
                            onChange={(e) => setForm({ ...form, effective_from: e.target.value })} />
                    </label>
                    <button type="submit" className="btn btn-primary btn-small">Guardar regla</button>
                </form>
            </section>

            <section className="pricing-card tariff-section" aria-labelledby="tariff-history-title">
                <h3 id="tariff-history-title">Historial de cambios de tarifas</h3>
                {history.length === 0 ? <p>Todavía no hay cambios registrados.</p> : (
                    <div className="tariff-table-scroll">
                        <table className="tariff-table">
                            <thead><tr><th>Registrado</th><th>Administrador</th><th>Cambio</th><th>Anterior</th><th>Nuevo</th><th>Vigencia</th></tr></thead>
                            <tbody>
                                {history.map(entry => (
                                    <tr key={entry.id}>
                                        <td>{new Date(entry.changed_at).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}</td>
                                        <td>{entry.changed_by_name || '—'}</td>
                                        <td>{KINDS[entry.kind]} · {entry.kind === 'rule' ? `${entry.rule_duration} min` : entry.pricing_name}</td>
                                        <td>{describeValue(entry, entry.previous_value, entry.previous_rule_tariff)}</td>
                                        <td>{describeValue(entry, entry.new_value, entry.new_rule_tariff)}</td>
                                        <td>{entry.effective_from ? formatDay(entry.effective_from) : 'Inmediata'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </>
    );
};

export default TariffRules;
