import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminLogin from './AdminLogin';
import { authAPI, storeSession } from '../services/api';

jest.mock('../services/api', () => ({
  authAPI: {
    login: jest.fn(), verifyCode: jest.fn(), setPassword: jest.fn(), resendCode: jest.fn(),
    recover: jest.fn(), verifyRecovery: jest.fn()
  },
  storeSession: jest.fn()
}));

const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = name => fireEvent.click(screen.getByRole('button', { name }));

test('a new device goes through code and new password before any session is stored', async () => {
  authAPI.login.mockResolvedValue({ data: { step: 'code', challenge: 'c1', emailHint: 'a***@example.test' } });
  authAPI.verifyCode.mockResolvedValue({ data: { step: 'new_password', challenge: 'c2' } });
  authAPI.setPassword.mockResolvedValue({ data: { token: 't', user: { role: 'admin' } } });
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AdminLogin /></MemoryRouter>);

  fill('Email', 'a@example.test');
  fill('Contraseña', 'old-password');
  press('Acceder');
  await screen.findByLabelText('Código de verificación');
  expect(storeSession).not.toHaveBeenCalled();
  const remember = screen.getByRole('checkbox', { name: 'Recordar este dispositivo durante 30 días' });
  expect(remember).not.toBeChecked();
  fireEvent.click(remember);
  fill('Código de verificación', '123456');
  press('Verificar');

  await screen.findByLabelText('Contraseña nueva');
  expect(storeSession).not.toHaveBeenCalled();
  fill('Contraseña nueva', 'a-completely-new-passphrase');
  fill('Repite la contraseña nueva', 'something-else-entirely');
  press('Guardar y entrar');
  expect(screen.getByRole('alert')).toHaveTextContent('no coinciden');
  fill('Repite la contraseña nueva', 'a-completely-new-passphrase');
  press('Guardar y entrar');

  await waitFor(() => expect(storeSession).toHaveBeenCalledWith({ token: 't', user: { role: 'admin' } }));
  expect(authAPI.verifyCode).toHaveBeenCalledWith({ challenge: 'c1', code: '123456', remember: true });
  expect(authAPI.setPassword).toHaveBeenCalledWith({ challenge: 'c2', newPassword: 'a-completely-new-passphrase', remember: true });
});

const page = () => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AdminLogin /></MemoryRouter>);

test('a forgotten password is recovered by code and ends in a new password', async () => {
  authAPI.recover.mockResolvedValue({ data: { step: 'recovery_code', challenge: 'r1' } });
  authAPI.verifyRecovery.mockResolvedValue({ data: { step: 'new_password', challenge: 'r2' } });
  page();
  press('¿Has olvidado tu contraseña?');
  fill('Email', 'a@example.test');
  press('Enviar código');
  await screen.findByLabelText('Código de verificación');
  expect(screen.queryByRole('button', { name: 'Reenviar código' })).toBeNull();
  fill('Código de verificación', '654321');
  press('Verificar');
  await screen.findByLabelText('Contraseña nueva');
  expect(authAPI.verifyRecovery).toHaveBeenCalledWith({ challenge: 'r1', code: '654321' });
});

test('an account without a security email is told what to do and gets no session', async () => {
  authAPI.login.mockResolvedValue({ data: { step: 'unconfigured', message: 'Pide a administración que lo configure.' } });
  storeSession.mockClear();
  page();
  fill('Email', 'a@example.test');
  fill('Contraseña', 'old-password');
  press('Acceder');
  await screen.findByText('Pide a administración que lo configure.');
  expect(screen.queryByRole('button', { name: 'Acceder' })).toBeNull();
  expect(storeSession).not.toHaveBeenCalled();
  press('Volver a empezar');
  expect(screen.getByRole('button', { name: 'Acceder' })).toBeInTheDocument();
});
