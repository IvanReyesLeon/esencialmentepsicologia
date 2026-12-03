const accounts = require('../services/security/accounts');
const { SecurityError, audit, publicUser, revokeAccount, revokeSession, transaction } = require('../services/security/store');

// Answers of this API are never cached, and unexpected errors never echo their content.
const handle = (work, fallback) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const body = await work(req, res);
    res.json(body ?? { ok: true });
  } catch (error) {
    if (error instanceof SecurityError) {
      return res.status(error.status).json({ message: error.message, code: error.code });
    }
    console.error(`${fallback}:`, error.message);
    res.status(500).json({ message: fallback });
  }
};

// Public: password, then (when required) email code, then (when required) a new password.
exports.login = handle(
  req => accounts.login(req, req.body?.email, req.body?.password),
  'Error al iniciar sesión');

exports.verifyCode = handle(
  (req, res) => accounts.verifyLoginCode(req, res, req.body?.challenge, req.body?.code, req.body?.remember),
  'Error al verificar el código');

exports.resendCode = handle(
  req => accounts.resendCode(req, req.body?.challenge),
  'Error al reenviar el código');

exports.setPassword = handle(
  (req, res) => accounts.setRequiredPassword(req, res, req.body?.challenge, req.body?.newPassword, req.body?.remember),
  'Error al guardar la contraseña');

exports.startRecovery = handle(req => accounts.startRecovery(req, req.body?.email), 'Error al iniciar la recuperación');

exports.verifyRecoveryCode = handle(
  req => accounts.verifyRecoveryCode(req, req.body?.challenge, req.body?.code),
  'Error al verificar el código');

exports.confirmEmail = handle(
  req => accounts.confirmAddressByLink(req, req.body?.token),
  'Error al confirmar el correo');

exports.describeInvitation = handle(
  req => accounts.describeInvitation(req, req.body?.token),
  'Error al comprobar la invitación');

exports.activate = handle(
  (req, res) => accounts.activate(req, res, req.body?.token, req.body?.password, req.body?.remember),
  'Error al activar la cuenta');

// Signed in.
exports.getMe = handle(req => ({
  ...publicUser(req.user),
  security_email: req.user.security_email,
  security_email_confirmed: Boolean(req.user.security_email_confirmed_at),
  security_email_verified_at: req.user.security_email_verified_at,
  password_changed_at: req.user.password_changed_at
}), 'Error al cargar la cuenta');

exports.changePassword = handle(
  async (req, res) => ({
    message: 'Contraseña actualizada correctamente',
    ...await accounts.changeOwnPassword(req, res, req.body?.currentPassword, req.body?.newPassword)
  }),
  'Error al cambiar la contraseña');

exports.logout = handle(async req => {
  await revokeSession(req.user.auth_session_id, 'logout');
  await audit('logout', { req, actor: req.user.id, target: req.user.id });
}, 'Error al cerrar la sesión');

exports.logoutAll = handle(async (req, res) => {
  await transaction(async client => {
    await revokeAccount(req.user.id, 'closed_by_user', client);
    await audit('sessions_closed', { req, actor: req.user.id, target: req.user.id, queryable: client });
  });
  res.clearCookie(accounts.deviceCookie(req.user.id), accounts.cookieOptions);
}, 'Error al cerrar las sesiones');

exports.startMailboxCheck = handle(req => accounts.startMailboxCheck(req), 'Error al enviar el código');

exports.verifyMailbox = handle(
  req => accounts.verifyMailbox(req, req.body?.challenge, req.body?.code),
  'Error al verificar el correo');

exports.handle = handle;
