const express = require('express');
const router = express.Router();
const controller = require('../controllers/authController');
const { auth } = require('../middleware/auth');
const sameSite = require('../middleware/trustedOrigin');

router.use(sameSite);

// Public routes. There is no public registration: administrators are created with
// create-admin.js and therapist accounts from the administration panel. None of these
// issues a session before every required check has passed.
router.post('/login', controller.login);
router.post('/verify-code', controller.verifyCode);
router.post('/resend-code', controller.resendCode);
router.post('/set-password', controller.setPassword);
router.post('/recover', controller.startRecovery);
router.post('/recover/verify', controller.verifyRecoveryCode);
// Links sent to a security address. The token travels in the body.
router.post('/confirm-email', controller.confirmEmail);
router.post('/invitation', controller.describeInvitation);
router.post('/activate', controller.activate);

// Protected routes
router.get('/me', auth, controller.getMe);
router.post('/change-password', auth, controller.changePassword);
router.post('/logout', auth, controller.logout);
router.post('/logout-all', auth, controller.logoutAll);
router.post('/verify-mailbox', auth, controller.startMailboxCheck);
router.post('/verify-mailbox/confirm', auth, controller.verifyMailbox);

module.exports = router;
