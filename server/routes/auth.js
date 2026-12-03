const express = require('express');
const router = express.Router();
const { login, getMe, changePassword } = require('../controllers/authController');
const { auth } = require('../middleware/auth');

// Public routes. There is no public registration: administrators are created with
// create-admin.js and therapist accounts from the administration panel.
router.post('/login', login);

// Protected route
router.get('/me', auth, getMe);
router.post('/change-password', auth, changePassword);

module.exports = router;
