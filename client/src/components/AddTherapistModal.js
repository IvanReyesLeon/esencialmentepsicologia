import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { securityAPI, therapistAPI } from '../services/api';
import StepUp, { stillVerified } from './StepUp';
import './AddTherapistModal.css';

// Colores predefinidos para el calendario (Google Calendar)
const CALENDAR_COLORS = [
    { id: 1, name: 'Lavanda', hex: '#7986CB' },
    { id: 2, name: 'Salvia', hex: '#33B679' },
    { id: 3, name: 'Uva', hex: '#8E24AA' },
    { id: 4, name: 'Flamingo', hex: '#E67C73' },
    { id: 5, name: 'Plátano', hex: '#F6BF26' },
    { id: 6, name: 'Mandarina', hex: '#F4511E' },
    { id: 7, name: 'Pavo real', hex: '#039BE5' },
    { id: 8, name: 'Grafito', hex: '#616161' },
    { id: 9, name: 'Arándano', hex: '#3F51B5' },
    { id: 10, name: 'Albahaca', hex: '#0B8043' },
    { id: 11, name: 'Tomate', hex: '#D50000' },
];

const suggestLogin = fullName => {
    const local = fullName.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z\s]/g, '').trim().replace(/\s+/g, '.');
    return local ? `${local}@esencialmentepsicologia.com` : '';
};

const EMPTY = {
    role: 'therapist', mode: 'new', therapistId: '', name: '', loginEmail: '', securityEmail: '',
    calendarColorId: '', calendarAlias: ''
};

/** Invites a new account. No password is chosen or sent by anyone but its owner. */
const AddTherapistModal = ({ isOpen, onClose, onSuccess }) => {
    const [form, setForm] = useState(EMPTY);
    const [loginEdited, setLoginEdited] = useState(false);
    const [profiles, setProfiles] = useState([]);
    const [usedColors, setUsedColors] = useState([]);
    const [verifiedUntil, setVerifiedUntil] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState(null);

    const checkIdentity = useCallback(() => securityAPI.overview()
        .then(({ data }) => setVerifiedUntil(stillVerified(data.elevatedUntil)))
        .catch(failure => setError(failure.response?.data?.message || 'No se ha podido comprobar la sesión.')), []);

    useEffect(() => {
        if (!isOpen) return;
        setForm(EMPTY);
        setLoginEdited(false);
        setError('');
        setResult(null);
        checkIdentity();
        Promise.all([therapistAPI.getWithoutAccount(), therapistAPI.getUsedColors()])
            .then(([free, colours]) => {
                setProfiles(free.data);
                setUsedColors(colours.data);
            })
            .catch(() => setError('No se han podido cargar los perfiles.'));
    }, [isOpen, checkIdentity]);

    const availableColors = useMemo(() => CALENDAR_COLORS.filter(color => !usedColors.includes(color.id)), [usedColors]);

    if (!isOpen) return null;

    const collaborator = form.role === 'therapist';
    const change = (field, value) => {
        setError('');
        setForm(current => {
            const next = { ...current, [field]: value };
            if (field === 'therapistId') {
                next.name = profiles.find(profile => profile.id === Number(value))?.full_name || '';
            }
            if (!loginEdited && (field === 'name' || field === 'therapistId')) next.loginEmail = suggestLogin(next.name);
            return next;
        });
    };

    const submit = async event => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const body = {
            name: form.name, loginEmail: form.loginEmail, securityEmail: form.securityEmail, role: form.role
        };
        if (collaborator && form.mode === 'existing') body.therapistId = Number(form.therapistId);
        if (collaborator && form.mode === 'new') {
            body.therapist = { calendarAlias: form.calendarAlias, calendarColorId: form.calendarColorId };
        }
        try {
            const { data } = await securityAPI.invite(body);
            setResult(data);
            onSuccess?.();
        } catch (failure) {
            if (failure.response?.data?.code === 'STEP_UP_REQUIRED') setVerifiedUntil(null);
            setError(failure.response?.data?.message || 'No se ha podido crear la cuenta.');
        } finally {
            setBusy(false);
        }
    };

    const field = (name, label, props = {}, help) => (
        <div className="form-group">
            <label htmlFor={`invite-${name}`}>{label}</label>
            <input id={`invite-${name}`} value={form[name]} onChange={event => {
                if (name === 'loginEmail') setLoginEdited(true);
                change(name, event.target.value);
            }} {...props} />
            {help && <small>{help}</small>}
        </div>
    );

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-content add-therapist-modal" role="dialog" aria-modal="true" aria-label="Invitar usuario"
                onClick={event => event.stopPropagation()}>
                <div className="modal-header">
                    <h2>Invitar usuario</h2>
                    <button type="button" className="modal-close" aria-label="Cerrar" onClick={onClose}>×</button>
                </div>

                {result ? (
                    <div>
                        <div className={result.sent ? 'success-message' : 'error-message'} role="status">
                            {result.sent
                                ? `Invitación enviada a ${form.securityEmail}. La cuenta queda pendiente hasta que la active.`
                                : 'La cuenta se ha creado, pero el correo no ha salido. Reenvía la invitación desde Seguridad.'}
                        </div>
                        <div className="modal-actions">
                            <button type="button" className="btn btn-primary" onClick={onClose}>Cerrar</button>
                        </div>
                    </div>
                ) : (
                    <>
                        {!verifiedUntil && <StepUp until={null} onVerified={checkIdentity} />}
                        <form onSubmit={submit}>
                            <div className="form-group">
                                <label htmlFor="invite-role">Rol *</label>
                                <select id="invite-role" value={form.role} onChange={event => change('role', event.target.value)}>
                                    <option value="therapist">Terapeuta</option>
                                    <option value="admin">Administración (acceso completo)</option>
                                </select>
                            </div>

                            {collaborator && (
                                <div className="form-group">
                                    <label htmlFor="invite-profile">Perfil de terapeuta *</label>
                                    <select id="invite-profile" value={form.mode === 'new' ? '' : form.therapistId}
                                        onChange={event => {
                                            const value = event.target.value;
                                            change('mode', value ? 'existing' : 'new');
                                            change('therapistId', value);
                                        }}>
                                        <option value="">Crear un perfil nuevo (oculto en la web)</option>
                                        {profiles.map(profile => (
                                            <option key={profile.id} value={profile.id}>
                                                {profile.full_name} {profile.is_active ? '(en la web)' : '(oculto)'}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            {field('name', 'Nombre completo *', { required: true, maxLength: 90, autoComplete: 'off' })}
                            {field('loginEmail', 'Identificador de acceso *', { type: 'email', required: true, autoComplete: 'off' },
                                'Con este correo iniciará sesión.')}
                            {field('securityEmail', 'Correo personal de seguridad *', { type: 'email', required: true, autoComplete: 'off' },
                                'Aquí recibirá la invitación y los códigos. Compruébalo con la persona antes de enviarlo.')}

                            {collaborator && form.mode === 'new' && (
                                <>
                                    {field('calendarAlias', 'Etiqueta de calendario', { maxLength: 40 },
                                        'Para detectar sesiones /nombre/. Si se deja vacía se usa el primer nombre.')}
                                    <div className="form-group">
                                        <span>Color del calendario</span>
                                        <div className="color-picker">
                                            {availableColors.map(color => (
                                                <button key={color.id} type="button" title={color.name} aria-label={color.name}
                                                    aria-pressed={form.calendarColorId === String(color.id)}
                                                    className={`color-option ${form.calendarColorId === String(color.id) ? 'selected' : ''}`}
                                                    style={{ backgroundColor: color.hex }}
                                                    onClick={() => change('calendarColorId', String(color.id))} />
                                            ))}
                                        </div>
                                    </div>
                                </>
                            )}

                            {error && <div className="error-message" role="alert">{error}</div>}

                            <div className="modal-actions">
                                <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancelar</button>
                                <button type="submit" className="btn btn-primary" disabled={busy || !verifiedUntil}>
                                    {busy ? 'Enviando...' : 'Crear y enviar invitación'}
                                </button>
                            </div>
                        </form>
                    </>
                )}
            </div>
        </div>
    );
};

export default AddTherapistModal;
