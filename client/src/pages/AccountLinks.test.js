import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ActivateAccount, ConfirmSecurityEmail } from './AccountLinks';
import { authAPI, storeSession } from '../services/api';

jest.mock('../services/api', () => ({
  authAPI: { invitation: jest.fn(), activate: jest.fn(), confirmEmail: jest.fn() },
  storeSession: jest.fn()
}));

const at = (element, entry) => render(
  <MemoryRouter initialEntries={[entry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{element}</MemoryRouter>);
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test('an invited person chooses a password and enters', async () => {
  authAPI.invitation.mockResolvedValue({ data: { account: 'new@example.test' } });
  authAPI.activate.mockResolvedValue({ data: { token: 't', user: { role: 'therapist' } } });
  at(<ActivateAccount />, '/admin/activar#token=abc');
  await screen.findByText('new@example.test');
  fill('Contraseña', 'a-completely-new-passphrase');
  fill('Repite la contraseña', 'a-completely-new-passphrase');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Recordar este dispositivo durante 30 días' }));
  fireEvent.click(screen.getByRole('button', { name: 'Activar y entrar' }));
  await waitFor(() => expect(storeSession).toHaveBeenCalled());
  expect(authAPI.activate).toHaveBeenCalledWith({ token: 'abc', password: 'a-completely-new-passphrase', remember: true });
});

test('a used or expired invitation explains itself instead of showing a form', async () => {
  authAPI.invitation.mockRejectedValue({ response: { data: { message: 'El enlace ha caducado.' } } });
  at(<ActivateAccount />, '/admin/activar#token=old');
  expect(await screen.findByRole('alert')).toHaveTextContent('caducado');
  expect(screen.queryByLabelText('Contraseña')).toBeNull();
});

test('opening the verification link confirms nothing until the button is pressed', async () => {
  authAPI.confirmEmail.mockResolvedValue({ data: { ok: true } });
  at(<ConfirmSecurityEmail />, '/admin/verificar-correo#token=xyz');
  expect(authAPI.confirmEmail).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar mi correo' }));
  await screen.findByText(/Correo de seguridad confirmado/);
  expect(authAPI.confirmEmail).toHaveBeenCalledWith('xyz');
});
