import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { authAPI, storeSession } from '../services/api';
import './AdminLogin.css';

// Steps: password, then (new device) email code, then (once) a new password.
// A forgotten password goes: address, email code, new password.
const ACTIONS = {
  password: 'Acceder', code: 'Verificar', new_password: 'Guardar y entrar',
  recover: 'Enviar código', recovery_code: 'Verificar'
};
const AdminLogin = () => {
  const [credentials, setCredentials] = useState({ email: '', password: '' });
  const [step, setStep] = useState({ name: 'password' });
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [passwords, setPasswords] = useState({ next: '', repeat: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const advance = (data) => {
    if (data.token) {
      storeSession(data);
      navigate('/admin/dashboard');
      return;
    }
    setCode('');
    setPasswords({ next: '', repeat: '' });
    setStep({ name: data.step, challenge: data.challenge, emailHint: data.emailHint, message: data.message });
  };

  const restart = () => {
    setStep({ name: 'password' });
    setCredentials(current => ({ ...current, password: '' }));
    setError('');
    setNotice('');
  };

  const run = async (work) => {
    setError('');
    setNotice('');
    setLoading(true);
    try {
      await work();
    } catch (err) {
      setError(err.response?.data?.message || 'No se ha podido completar. Inténtalo de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  const submit = (event) => {
    event.preventDefault();
    if (step.name === 'password') {
      return run(async () => advance((await authAPI.login(credentials)).data));
    }
    if (step.name === 'recover') {
      return run(async () => advance((await authAPI.recover(credentials.email)).data));
    }
    if (step.name === 'recovery_code') {
      return run(async () => advance((await authAPI.verifyRecovery({ challenge: step.challenge, code })).data));
    }
    if (step.name === 'code') {
      return run(async () => advance((await authAPI.verifyCode({ challenge: step.challenge, code, remember })).data));
    }
    if (passwords.next !== passwords.repeat) {
      setError('Las contraseñas no coinciden.');
      return null;
    }
    return run(async () => advance(
      (await authAPI.setPassword({ challenge: step.challenge, newPassword: passwords.next, remember })).data));
  };

  const resend = () => run(async () => {
    await authAPI.resendCode(step.challenge);
    setCode('');
    setNotice('Te hemos enviado un código nuevo. El anterior ya no sirve.');
  });

  return (
    <div className="admin-login">
      <div className="login-container">
        <div className="login-form">
          <h2>Panel de Administración</h2>
          <p>Esencialmente Psicología</p>

          <form onSubmit={submit}>
            {step.name === 'password' && (
              <>
                <div className="form-group">
                  <label htmlFor="login-email">Email</label>
                  <input
                    id="login-email"
                    type="email"
                    value={credentials.email}
                    onChange={(e) => setCredentials({ ...credentials, email: e.target.value })}
                    placeholder="nombre@esencialmentepsicologia.com"
                    required
                    autoComplete="username"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="login-password">Contraseña</label>
                  <input
                    id="login-password"
                    type="password"
                    value={credentials.password}
                    onChange={(e) => setCredentials({ ...credentials, password: e.target.value })}
                    placeholder="Ingresa tu contraseña"
                    required
                    autoComplete="current-password"
                  />
                </div>
              </>
            )}

            {step.name === 'recover' && (
              <>
                <p className="login-help">
                  Escribe tu identificador de acceso. Enviaremos un código a tu correo de seguridad.
                </p>
                <div className="form-group">
                  <label htmlFor="recover-email">Email</label>
                  <input
                    id="recover-email"
                    type="email"
                    value={credentials.email}
                    onChange={(e) => setCredentials({ ...credentials, email: e.target.value })}
                    required
                    autoComplete="username"
                    autoFocus
                  />
                </div>
                <p className="login-help">
                  Si ya no tienes acceso a tu correo de seguridad, pide ayuda a administración.
                </p>
              </>
            )}

            {step.name === 'unconfigured' && (
              <p className="login-help" role="status">{step.message}</p>
            )}

            {(step.name === 'code' || step.name === 'recovery_code') && (
              <>
                <p className="login-help">
                  {step.name === 'code'
                    ? `Hemos enviado un código de 6 cifras a ${step.emailHint}. Caduca en 10 minutos.`
                    : 'Si la cuenta puede recuperarse, te llegará un código de 6 cifras a tu correo de seguridad. Caduca en 10 minutos.'}
                </p>
                <div className="form-group">
                  <label htmlFor="login-code">Código de verificación</label>
                  <input
                    id="login-code"
                    className="login-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    required
                    autoFocus
                  />
                </div>
              </>
            )}

            {step.name === 'new_password' && (
              <>
                <p className="login-help">
                  Para continuar tienes que elegir una contraseña nueva. Solo se pide una vez.
                  Mínimo 14 caracteres y distinta de la anterior.
                </p>
                <input type="email" value={credentials.email} autoComplete="username" readOnly hidden />
                <div className="form-group">
                  <label htmlFor="login-new">Contraseña nueva</label>
                  <input
                    id="login-new"
                    type="password"
                    autoComplete="new-password"
                    minLength={14}
                    value={passwords.next}
                    onChange={(e) => setPasswords({ ...passwords, next: e.target.value })}
                    required
                    autoFocus
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="login-repeat">Repite la contraseña nueva</label>
                  <input
                    id="login-repeat"
                    type="password"
                    autoComplete="new-password"
                    minLength={14}
                    value={passwords.repeat}
                    onChange={(e) => setPasswords({ ...passwords, repeat: e.target.value })}
                    required
                  />
                </div>
              </>
            )}

            {(step.name === 'code' || step.name === 'new_password') && (
              <label className="login-remember">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span>Recordar este dispositivo durante 30 días</span>
              </label>
            )}

            {error && <div className="message error" role="alert">{error}</div>}
            {notice && <div className="message" role="status">{notice}</div>}

            {step.name !== 'unconfigured' && (
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Un momento...' : ACTIONS[step.name]}
              </button>
            )}

            {step.name === 'password' && (
              <div className="login-links">
                <button type="button" onClick={() => { setError(''); setStep({ name: 'recover' }); }}>
                  ¿Has olvidado tu contraseña?
                </button>
              </div>
            )}

            {step.name !== 'password' && (
              <div className="login-links">
                {step.name === 'code' && (
                  <button type="button" onClick={resend} disabled={loading}>Reenviar código</button>
                )}
                <button type="button" onClick={restart}>Volver a empezar</button>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};

export default AdminLogin;
