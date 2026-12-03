const express = require('express');
const router = express.Router();
const { auth, admin, recentlyVerified } = require('../middleware/auth');
const sameSite = require('../middleware/trustedOrigin');
const { handle } = require('../controllers/authController');
const accounts = require('../services/security/accounts');
const panel = require('../services/security/administration');
const invitations = require('../services/security/invitations');

const failed = 'Error en la operación de seguridad';
const administrator = [sameSite, auth, admin];
const critical = [...administrator, recentlyVerified];
const userId = req => Number(req.params.id) || 0;

router.get('/', administrator, handle(req => panel.overview(req), failed));

// Recent authentication: password again and a new email code.
router.post('/step-up', administrator, handle(req => accounts.startStepUp(req, req.body?.password), failed));
router.post('/step-up/confirm', administrator, handle(
    async req => ({ elevatedUntil: await accounts.verifyStepUp(req, req.body?.challenge, req.body?.code) }), failed));

// New accounts and their invitations.
router.post('/users', critical, handle(req => invitations.invite(req, req.body), failed));
router.post('/users/:id/invitation', critical, handle(req => invitations.send(req, userId(req)), failed));
router.delete('/users/:id/invitation', critical, handle(req => invitations.cancel(req, userId(req)), failed));

// One account.
router.put('/users/:id/security-email', critical,
    handle(req => panel.setSecurityEmail(req, req.params.id, req.body?.email), failed));
router.post('/users/:id/security-email/confirm', critical,
    handle(req => panel.confirmSecurityEmail(req, req.params.id), failed));
router.post('/users/:id/security-email/check', critical,
    handle(req => panel.sendAddressCheck(req, req.params.id), failed));
router.post('/users/:id/close-sessions', critical, handle(req => panel.closeSessions(req, req.params.id), failed));
router.post('/users/:id/require-password-change', critical,
    handle(req => panel.requirePasswordChange(req, req.params.id), failed));
router.put('/users/:id/active', critical, handle(req => panel.setActive(req, req.params.id, req.body?.active), failed));
router.delete('/users/:id/devices', critical, handle(req => panel.revokeUserDevices(req, req.params.id), failed));
router.delete('/devices/:id', critical, handle(req => panel.revokeDevice(req, req.params.id), failed));

// Everybody.
router.post('/logout-everyone', critical, handle(req => panel.logoutEveryone(req), failed));
router.delete('/devices', critical, handle(req => panel.revokeEveryDevice(req), failed));
router.post('/require-password-change', critical, handle(req => panel.requireEveryPasswordChange(req), failed));
router.put('/enforcement', critical, handle(req => panel.setEnforcement(req, req.body?.enabled), failed));
router.put('/invitation-hours', critical, handle(req => panel.setInvitationHours(req, req.body?.hours), failed));

module.exports = router;
