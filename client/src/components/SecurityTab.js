import React, { useCallback, useEffect, useState } from 'react';
import { securityAPI } from '../services/api';
import AddTherapistModal from './AddTherapistModal';
import ConfirmModal from './ConfirmModal';
import AccountSecurity, { dateTime } from './AccountSecurity';
import StepUp, { stillVerified } from './StepUp';
import './SecurityTab.css';

const EVENTS = {
    login_failed: 'Intento de acceso fallido', login_restricted: 'Acceso sin correo de seguridad',
    code_failed: 'Código erróneo', link_failed: 'Enlace no válido', recovery_ignored: 'Recuperación no atendida',
    password_changed: 'Contraseña cambiada', device_trusted: 'Dispositivo recordado',
    device_revoked: 'Dispositivo revocado', devices_revoked: 'Dispositivos revocados',
    global_devices_revoked: 'Todos los dispositivos revocados', sessions_closed: 'Sesiones cerradas',
    password_change_required: 'Cambio de contraseña exigido', global_logout: 'Cierre global de sesiones',
    global_password_change_required: 'Cambio de contraseña exigido a todos',
    security_email_changed: 'Correo de seguridad cambiado', security_email_confirmed: 'Correo de seguridad confirmado',
    security_email_check_sent: 'Verificación de correo enviada', security_email_verified: 'Correo de seguridad verificado',
    account_invited: 'Cuenta creada', invitation_sent: 'Invitación enviada', invitation_cancelled: 'Invitación cancelada',
    account_activated: 'Cuenta activada', account_deactivated: 'Cuenta desactivada',
    account_reactivated: 'Cuenta reactivada', invitation_hours_changed: 'Caducidad de invitaciones cambiada',
    enforcement_on: 'Verificación por correo activada', enforcement_off: 'Verificación por correo desactivada'
};

const INVITATION = { pending: 'Pendiente de activación', expired: 'Invitación caducada', cancelled: 'Invitación cancelada' };

const browser = client => {
    const name = /Edg\//.test(client) ? 'Edge' : /Firefox\//.test(client) ? 'Firefox'
        : /Chrome\//.test(client) ? 'Chrome' : /Safari\//.test(client) ? 'Safari' : 'Navegador';
    const system = /iPhone|iPad/.test(client) ? 'iOS' : /Android/.test(client) ? 'Android'
        : /Windows/.test(client) ? 'Windows' : /Mac OS/.test(client) ? 'macOS' : /Linux/.test(client) ? 'Linux' : '';
    return `${name} ${system}`.trim();
};

const emailState = user => {
    if (!user.security_email) return 'Sin configurar';
    if (!user.security_email_confirmed_at) return 'Propuesto, sin confirmar';
    if (!user.security_email_verified_at) return 'Confirmado, falta verificar la recepción';
    return `Verificado el ${dateTime(user.security_email_verified_at)}`;
};

/** Form to set or replace the security address of one account. */
const AddressForm = ({ user, disabled, onSave }) => {
    const [open, setOpen] = useState(false);
    const [address, setAddress] = useState('');
    if (!open) {
        return (
            <button type="button" className="security-button" disabled={disabled} onClick={() => setOpen(true)}>
                {user.security_email ? 'Cambiar correo de seguridad' : 'Configurar correo de seguridad'}
            </button>
        );
    }
    return (
        <form className="security-inline security-address" onSubmit={event => {
            event.preventDefault();
            setOpen(false);
            onSave(address);
            setAddress('');
        }}>
            <label htmlFor={`address-${user.id}`}>Nuevo correo de seguridad de {user.email}</label>
            <input id={`address-${user.id}`} type="email" required autoComplete="off" autoFocus
                value={address} onChange={event => setAddress(event.target.value)} />
            <button type="submit" className="security-button" disabled={disabled}>Guardar</button>
            <button type="button" className="security-button" onClick={() => setOpen(false)}>Cancelar</button>
        </form>
    );
};

const SecurityTab = () => {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [pending, setPending] = useState(null);
    const [inviting, setInviting] = useState(false);
    const [hours, setHours] = useState('');

    const load = useCallback(async () => {
        try {
            const next = (await securityAPI.overview()).data;
            setData(next);
            setHours(String(next.invitationHours));
        } catch (failure) {
            setError(failure.response?.data?.message || 'No se ha podido cargar la seguridad.');
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    if (!data) return <p role="status">{error || 'Cargando...'}</p>;

    const verified = stillVerified(data.elevatedUntil);
    const { summary } = data;
    const name = id => data.users.find(user => user.id === id)?.email || '—';

    const execute = async () => {
        const action = pending;
        setPending(null);
        setError('');
        setNotice('');
        try {
            const result = await action.run();
            if (action.done) setNotice(action.done(result?.data));
        } catch (failure) {
            setError(failure.response?.data?.message || 'La operación no se ha completado.');
        }
        await load();
    };

    const ask = (title, message, run, done) => setPending({ title, message, run, done });
    // Operations that end the current session leave through the sign-in page.
    const andLeave = run => async () => { await run(); window.location.assign('/admin'); };
    const button = (label, onClick, danger = false) => (
        <button type="button" className={`security-button ${danger ? 'danger' : ''}`}
            disabled={!verified} onClick={onClick}>{label}</button>
    );

    const saveAddress = user => address => ask('Cambiar correo de seguridad',
        `Los códigos de ${user.email} se enviarán a ${address}. Confirma que has comprobado que es de esa persona. Se cerrarán sus sesiones y dispositivos.`,
        async () => {
            await securityAPI.setSecurityEmail(user.id, address);
            if (user.id === data.me) window.location.assign('/admin');
        },
        () => (user.activated_at ? 'Correo guardado. Envía ahora la verificación.' : 'Correo guardado. Reenvía la invitación.'));

    const accountActions = user => {
        const who = user.email;
        if (!user.activated_at) {
            return (
                <>
                    {button(user.invitation === 'cancelled' ? 'Reactivar e invitar' : 'Reenviar invitación',
                        () => ask('Enviar invitación', `Se enviará un enlace nuevo a ${user.security_email}. El anterior dejará de servir.`,
                            () => securityAPI.sendInvitation(user.id),
                            result => (result.sent ? 'Invitación enviada.' : 'El correo no ha salido. Inténtalo más tarde.')))}
                    {user.invitation !== 'cancelled' && button('Cancelar invitación',
                        () => ask('Cancelar invitación', `${who} no podrá activar la cuenta.`,
                            () => securityAPI.cancelInvitation(user.id)), true)}
                    <AddressForm user={user} disabled={!verified} onSave={saveAddress(user)} />
                </>
            );
        }
        return (
            <>
                <AddressForm user={user} disabled={!verified} onSave={saveAddress(user)} />
                {user.security_email && !user.security_email_confirmed_at && button('Confirmar este correo',
                    () => ask('Confirmar correo de seguridad',
                        `Confirma solo si has comprobado por un canal fiable que ${user.security_email} pertenece a ${who}.`,
                        () => securityAPI.confirmSecurityEmail(user.id), () => 'Correo confirmado.'))}
                {user.is_active && user.security_email_confirmed_at && button('Enviar verificación',
                    () => ask('Enviar verificación', `Se enviará un enlace de comprobación a ${user.security_email}.`,
                        () => securityAPI.sendAddressCheck(user.id), () => 'Enlace enviado.'))}
                {user.is_active && (
                    <>
                        {button('Cerrar sesiones', () => ask('Cerrar sesiones', `Se cerrarán las sesiones de ${who}.`,
                            () => securityAPI.closeSessions(user.id)))}
                        {user.devices.length > 0 && button('Revocar sus dispositivos',
                            () => ask('Revocar dispositivos', `${who} tendrá que pedir un código en su próximo acceso.`,
                                () => securityAPI.revokeUserDevices(user.id)))}
                        {button('Exigir cambio de contraseña', () => ask('Exigir cambio de contraseña',
                            `${who} tendrá que elegir una contraseña nueva en su próximo acceso.`,
                            () => securityAPI.requirePasswordChange(user.id)))}
                    </>
                )}
                {user.role !== 'admin' && (user.is_active
                    ? button('Desactivar cuenta', () => ask('Desactivar cuenta',
                        `${who} dejará de poder entrar. No se borra ningún dato.`,
                        () => securityAPI.setActive(user.id, false)), true)
                    : button('Reactivar cuenta', () => ask('Reactivar cuenta', `${who} podrá volver a entrar.`,
                        () => securityAPI.setActive(user.id, true))))}
            </>
        );
    };

    return (
        <div className="security-tab">
            <AccountSecurity onLogoutEverywhere={() => ask('Cerrar mis sesiones',
                'Se cerrarán tus sesiones y dispositivos, incluido este.',
                andLeave(() => securityAPI.closeSessions(data.me)))} />

            <StepUp until={verified} onVerified={load} />

            {error && <p className="security-error" role="alert">{error}</p>}
            {notice && <p className="security-notice" role="status">{notice}</p>}

            <div className="security-card">
                <h3>Verificación por correo y cambio obligatorio</h3>
                <p>
                    Estado: <strong>{data.enforcement ? 'activada' : 'desactivada'}</strong>.
                    {!data.enforcement && ' Se puede activar cuando todas las cuentas de administración hayan verificado su correo de seguridad.'}
                </p>
                <p>
                    Cuentas activas: <strong>{summary.active}</strong> · al día: <strong>{summary.updated}</strong> ·
                    pendientes: <strong>{summary.pending}</strong> · con correo de seguridad confirmado:{' '}
                    <strong>{summary.withSecurityEmail}</strong> · verificado: <strong>{summary.verified}</strong>
                </p>
                {data.enforcement
                    ? button('Desactivar verificación', () => ask('Desactivar la verificación',
                        'Se podrá entrar solo con la contraseña. Úsalo solo si el correo no funciona.',
                        () => securityAPI.setEnforcement(false)), true)
                    : button('Activar verificación', () => ask('Activar la verificación',
                        `Se cerrarán todas las sesiones, incluida la tuya. Las cuentas sin correo de seguridad confirmado (${summary.active - summary.withSecurityEmail}) no podrán entrar hasta que se configure.`,
                        andLeave(() => securityAPI.setEnforcement(true))))}
                {button('Cerrar todas las sesiones', () => ask('Cierre global',
                    'Se cerrarán todas las sesiones y dispositivos de todos los usuarios, incluida la tuya.',
                    andLeave(() => securityAPI.logoutEveryone())), true)}
                {button('Revocar todos los dispositivos', () => ask('Revocar todos los dispositivos',
                    'Todos tendrán que pedir un código en su próximo acceso.',
                    () => securityAPI.revokeEveryDevice()), true)}
                {button('Exigir cambio de contraseña a todos', () => ask('Cambio de contraseña para todos',
                    'Todos tendrán que elegir una contraseña nueva en su próximo acceso. Se cerrarán todas las sesiones, incluida la tuya.',
                    andLeave(() => securityAPI.requireEveryPasswordChange())), true)}
            </div>

            <div className="security-card">
                <h3>Cuentas</h3>
                <div className="security-inline">
                    <button type="button" className="security-button" onClick={() => setInviting(true)}>Invitar usuario</button>
                    <label htmlFor="invitation-hours">Caducidad de las invitaciones (horas)</label>
                    <input id="invitation-hours" type="number" min="1" max="168" value={hours}
                        onChange={event => setHours(event.target.value)} />
                    {button('Guardar', () => ask('Caducidad de invitaciones', `Las próximas invitaciones caducarán en ${hours} horas.`,
                        () => securityAPI.setInvitationHours(Number(hours)), () => 'Caducidad guardada.'))}
                </div>
                {data.users.map(user => (
                    <section key={user.id} className={`security-user ${user.is_active ? '' : 'inactive'}`} aria-label={user.email}>
                        <h4>{user.email} <small>
                            {user.role === 'admin' ? 'Administración' : 'Terapeuta'} · {user.username}
                            {user.activated_at ? (user.is_active ? '' : ' · desactivada') : ` · ${INVITATION[user.invitation]}`}
                        </small></h4>
                        <dl>
                            <div><dt>Correo de seguridad</dt><dd>{user.security_email || '—'}</dd></div>
                            <div><dt>Estado del correo</dt><dd>{emailState(user)}</dd></div>
                            <div><dt>Cambio obligatorio</dt><dd>{!user.activated_at ? '—' : user.must_change_password ? 'Pendiente' : 'Completado'}</dd></div>
                            <div><dt>Último cambio de contraseña</dt><dd>{dateTime(user.password_changed_at)}</dd></div>
                            <div><dt>Último acceso</dt><dd>{dateTime(user.last_login_at)}</dd></div>
                            <div><dt>Sesiones abiertas</dt><dd>{user.open_sessions}</dd></div>
                        </dl>
                        {user.devices.length > 0 && (
                            <ul>
                                {user.devices.map(device => (
                                    <li key={device.id}>
                                        <span>{browser(device.client || '')} · recordado hasta {dateTime(device.expires_at)}</span>
                                        {button('Revocar', () => ask('Revocar dispositivo',
                                            'El próximo acceso desde ese dispositivo pedirá un código.',
                                            () => securityAPI.revokeDevice(device.id)))}
                                    </li>
                                ))}
                            </ul>
                        )}
                        <div className="security-actions">{accountActions(user)}</div>
                    </section>
                ))}
            </div>

            <div className="security-card">
                <h3>Actividad reciente</h3>
                <ul>
                    {data.events.map(event => (
                        <li key={event.id}>
                            <span>{dateTime(event.at)} · {EVENTS[event.event] || event.event}</span>
                            <span>{event.target_user_id ? name(event.target_user_id) : event.actor_user_id ? name(event.actor_user_id) : 'Sin cuenta'}</span>
                        </li>
                    ))}
                </ul>
            </div>

            <AddTherapistModal isOpen={inviting} onClose={() => { setInviting(false); load(); }} />
            <ConfirmModal isOpen={Boolean(pending)} onClose={() => setPending(null)} onConfirm={execute}
                title={pending?.title} message={pending?.message} isDanger />
        </div>
    );
};

export default SecurityTab;
