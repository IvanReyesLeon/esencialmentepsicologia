const express = require('express');
const router = express.Router();
const { auth, admin } = require('../middleware/auth');
const {
  getAllPricing,
  getAdminPricing,
  getPricing,
  upsertPricing,
  updatePricing,
  deletePricing,
  previewChange,
  getRules,
  saveRule,
  getHistory
} = require('../controllers/pricingController');

// Public routes
router.get('/', getAllPricing);
router.get('/admin', auth, admin, getAdminPricing);
router.get('/rules', auth, admin, getRules);
router.get('/history', auth, admin, getHistory);
router.post('/preview', auth, admin, previewChange);
router.put('/rules', auth, admin, saveRule);
router.get('/:id', getPricing);

// Protected routes (admin only)
router.post('/', auth, admin, upsertPricing);
router.put('/:id', auth, admin, updatePricing);
router.delete('/:id', auth, admin, deletePricing);

module.exports = router;
