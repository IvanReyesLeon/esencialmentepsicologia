import React, { useEffect, useState } from 'react';
import { authAPI } from '../services/api';
import './SecurityTab.css';

export const dateTime = value => value
    ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
    : '—';

/** Own account: proof that the mailbox receives codes, and closing every session. */
const AccountSecurity = ({ onLogoutEverywhere }) => {
    const [me, setMe] = useState(null);
    const [challenge, setChallenge] = useState(null);
    const [code, setCode] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);

    const load = () => authAPI.getMe().then(({ data }) => setMe(data)).catch(() => {});
    useEffect(() => { load(); }, []);

    const run = async work => {
        setBusy(true);
        setMessage('');
        try {
            await work();
        } catch (error) {
            setMessage(error.response?.data?.message || 'No se ha podido completar.');
        } finally {
            setBusy(false);
        }
    };

    const send = () => run(async () => {
        const { data } = await authAPI.startMailboxCheck();
        setChallenge(data);
        setCode('');
    });

    const confirm = () => run(async () => {
        await authAPI.confirmMailbox({ challenge: challenge.challenge, code });
        setChallenge(null);
        setMessage('Correo verificado.');
        await load();
    });

    return (
        <div className="security-card">
            <h3>Correo de seguridad</h3>
            {me && (me.security_email_confirmed ? (
                <p>
                    <strong>{me.security_email}</strong>:{' '}
                    {me.security_email_verified_at ? `verificado el ${dateTime(me.security_email_verified_at)}` : 'sin verificar'}.
                </p>
            ) : (
                <p>Tu cuenta aún no tiene un correo de seguridad confirmado. Pide a administración que lo configure.</p>
            ))}
            {me?.security_email_confirmed && !challenge && (
                <button type="button" className="security-button" onClick={send} disabled={busy}>
                    {me.security_email_verified_at ? 'Volver a comprobar' : 'Enviar código de comprobación'}
                </button>
            )}
            {challenge && (
                <div className="security-inline">
                    <label htmlFor="mailbox-code">Código enviado a {challenge.emailHint}</label>
                    <input id="mailbox-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                        value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
                    <button type="button" className="security-button" onClick={confirm} disabled={busy || code.length !== 6}>
                        Confirmar
                    </button>
                </div>
            )}
            {message && <p role="status">{message}</p>}
            <button type="button" className="security-button danger" onClick={onLogoutEverywhere}>
                Cerrar sesión en todos mis dispositivos
            </button>
        </div>
    );
};

export default AccountSecurity;
