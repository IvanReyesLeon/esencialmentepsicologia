const express = require('express');
const router = express.Router();
const { auth, admin, recentlyVerified } = require('../middleware/auth');
const upload = require('../middleware/upload');
const {
  getTherapists,
  getTherapist,
  createTherapist,
  updateTherapist,
  updateTherapistPhoto,
  deleteTherapist,
  getUsedColors,
  getTherapistsWithoutAccount,
  getHiddenTherapists,
  activateTherapistHandler,
  checkTherapistHasAccount,
  hideTherapistHandler,
  deleteTherapistAccountHandler,
  getTherapistsWithAccountHandler,
  deleteTherapistCompletelyHandler
} = require('../controllers/therapistController');

// Public routes
router.get('/', getTherapists);

// Protected routes (admin only) - ALL specific paths BEFORE dynamic :id
router.get('/colors/used', auth, admin, getUsedColors);
router.get('/without-account', auth, admin, getTherapistsWithoutAccount);
router.get('/with-account', auth, admin, getTherapistsWithAccountHandler);
router.get('/hidden', auth, admin, getHiddenTherapists);
router.post('/', auth, admin, upload.single('photo'), createTherapist);

// Dynamic :id routes (must come AFTER specific paths)
router.get('/:id', getTherapist);
router.get('/:id/has-account', auth, admin, checkTherapistHasAccount);
router.put('/:id/activate', auth, admin, activateTherapistHandler);
router.put('/:id/hide', auth, admin, hideTherapistHandler);
router.put('/:id/photo', auth, admin, updateTherapistPhoto);
router.put('/:id', auth, admin, upload.single('photo'), updateTherapist);
// Deleting an account needs a recently confirmed identity. Accounts are created by invitation
// under /api/admin/security.
router.delete('/:id/account', auth, admin, recentlyVerified, deleteTherapistAccountHandler);
router.delete('/:id/complete', auth, admin, recentlyVerified, deleteTherapistCompletelyHandler);
router.delete('/:id', auth, admin, deleteTherapist);

module.exports = router;
