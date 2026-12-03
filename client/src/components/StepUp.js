import React, { useState } from 'react';
import { securityAPI } from '../services/api';
import { dateTime } from './AccountSecurity';
import './SecurityTab.css';

/** Confirms identity with password and email code before critical operations. */
const StepUp = ({ until, onVerified }) => {
    const [password, setPassword] = useState('');
    const [challenge, setChallenge] = useState(null);
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    if (until) {
        return <p className="security-verified" role="status">Identidad confirmada hasta las {dateTime(until)}.</p>;
    }

    const submit = async event => {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
            if (!challenge) {
                setChallenge((await securityAPI.stepUp(password)).data);
                setPassword('');
            } else {
                await securityAPI.confirmStepUp({ challenge: challenge.challenge, code });
                setChallenge(null);
                setCode('');
                await onVerified();
            }
        } catch (failure) {
            setError(failure.response?.data?.message || 'No se ha podido confirmar.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className="security-card security-inline" onSubmit={submit}>
            <p>Para hacer cambios, confirma tu identidad con tu contraseña y un código enviado a tu correo de seguridad.</p>
            {!challenge ? (
                <>
                    <label htmlFor="step-password">Tu contraseña</label>
                    <input id="step-password" type="password" autoComplete="current-password" required
                        value={password} onChange={event => setPassword(event.target.value)} />
                </>
            ) : (
                <>
                    <label htmlFor="step-code">Código enviado a {challenge.emailHint}</label>
                    <input id="step-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required
                        value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
                </>
            )}
            <button type="submit" className="security-button" disabled={busy}>
                {challenge ? 'Confirmar' : 'Enviar código'}
            </button>
            {error && <p className="security-error" role="alert">{error}</p>}
        </form>
    );
};

/** The moment until which the identity is confirmed, if it still is. */
export const stillVerified = until => (until && new Date(until) > new Date() ? until : null);

export default StepUp;
