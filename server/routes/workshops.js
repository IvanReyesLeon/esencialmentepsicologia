const express = require('express');
const router = express.Router();
const { auth, admin, adminWhen } = require('../middleware/auth');
const upload = require('../middleware/upload');
const {
    getAllWorkshops,
    getWorkshop,
    createWorkshop,
    updateWorkshop,
    deleteWorkshop,
    deleteWorkshopPermanently,
    addWorkshopImage,
    deleteWorkshopImage,
    getRegistrations,
    registerToWorkshop,
    addManualRegistration,
    updateRegistrationStatus,
    deleteRegistration,
    getWorkshopStats
} = require('../controllers/workshopController');

// Public routes
router.get('/', adminWhen(req => req.query.all !== undefined), getAllWorkshops);
router.get('/:id', getWorkshop);
router.post('/:id/register', registerToWorkshop);  // Inscripción pública

// Admin routes - Workshops
router.post('/', auth, admin, upload.array('images', 5), createWorkshop);
router.put('/:id', auth, admin, upload.array('images', 5), updateWorkshop);
router.delete('/:id', auth, admin, deleteWorkshop);
router.delete('/:id/permanent', auth, admin, deleteWorkshopPermanently);
router.post('/:id/images', auth, admin, upload.single('image'), addWorkshopImage);
router.delete('/images/:imageId', auth, admin, deleteWorkshopImage);

// Admin routes - Registrations
router.get('/:id/registrations', auth, admin, getRegistrations);
router.get('/:id/stats', auth, admin, getWorkshopStats);
router.post('/:id/registrations/manual', auth, admin, addManualRegistration);
router.put('/registrations/:registrationId', auth, admin, updateRegistrationStatus);
router.delete('/registrations/:registrationId', auth, admin, deleteRegistration);

module.exports = router;
