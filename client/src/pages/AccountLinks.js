import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { authAPI, storeSession } from '../services/api';
import './AdminLogin.css';

// The secret travels after "#", which browsers never send to a server.
const useLinkToken = () => new URLSearchParams(useLocation().hash.slice(1)).get('token') || '';

const BROKEN = 'El enlace está incompleto. Abre el que te llegó por correo.';
const message = error => error.response?.data?.message || 'No se ha podido completar. Inténtalo de nuevo.';

const Frame = ({ title, children }) => (
  <div className="admin-login">
    <div className="login-container">
      <div className="login-form">
        <h2>{title}</h2>
        <p>Esencialmente Psicología</p>
        {children}
        <div className="login-links"><Link to="/admin">Ir al acceso</Link></div>
      </div>
    </div>
  </div>
);

/** First access of an invited account: its owner chooses the password. */
export const ActivateAccount = () => {
  const token = useLinkToken();
  const navigate = useNavigate();
  const [account, setAccount] = useState('');
  const [passwords, setPasswords] = useState({ next: '', repeat: '' });
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState(token ? '' : BROKEN);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    authAPI.invitation(token).then(({ data }) => setAccount(data.account)).catch(failure => setError(message(failure)));
  }, [token]);

  const submit = async event => {
    event.preventDefault();
    if (passwords.next !== passwords.repeat) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      storeSession((await authAPI.activate({ token, password: passwords.next, remember })).data);
      navigate('/admin/dashboard', { replace: true });
    } catch (failure) {
      setError(message(failure));
      setBusy(false);
    }
  };

  const input = (name, label) => (
    <div className="form-group">
      <label htmlFor={`activate-${name}`}>{label}</label>
      <input id={`activate-${name}`} type="password" autoComplete="new-password" minLength={14} required
        value={passwords[name]} onChange={event => setPasswords({ ...passwords, [name]: event.target.value })} />
    </div>
  );

  return (
    <Frame title="Activa tu cuenta">
      {!account && !error && <p className="login-help" role="status">Comprobando la invitación...</p>}
      {!account && error && <div className="message error" role="alert">{error}</div>}
      {account && (
        <form onSubmit={submit}>
          <p className="login-help">
            Tu identificador de acceso es <strong>{account}</strong>. Elige una contraseña de 14 caracteres como mínimo.
          </p>
          <input type="email" value={account} autoComplete="username" readOnly hidden />
          {input('next', 'Contraseña')}
          {input('repeat', 'Repite la contraseña')}
          <label className="login-remember">
            <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
            <span>Recordar este dispositivo durante 30 días</span>
          </label>
          {error && <div className="message error" role="alert">{error}</div>}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Un momento...' : 'Activar y entrar'}
          </button>
        </form>
      )}
    </Frame>
  );
};

/** Proof that the owner of an account receives mail at its security address. */
export const ConfirmSecurityEmail = () => {
  const token = useLinkToken();
  const [state, setState] = useState({ done: false, error: token ? '' : BROKEN, busy: false });

  // Only a person pressing the button confirms; mail scanners that open links do not.
  const confirm = async () => {
    setState({ done: false, error: '', busy: true });
    try {
      await authAPI.confirmEmail(token);
      setState({ done: true, error: '', busy: false });
    } catch (failure) {
      setState({ done: false, error: message(failure), busy: false });
    }
  };

  return (
    <Frame title="Confirma tu correo">
      {state.done ? (
        <p className="login-help" role="status">Correo de seguridad confirmado. Ya puedes cerrar esta página.</p>
      ) : (
        <>
          <p className="login-help">Pulsa el botón para confirmar que recibes el correo de seguridad de tu cuenta.</p>
          {state.error && <div className="message error" role="alert">{state.error}</div>}
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={!token || state.busy}>
            Confirmar mi correo
          </button>
        </>
      )}
    </Frame>
  );
};
