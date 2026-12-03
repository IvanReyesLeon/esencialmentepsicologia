const express = require('express');
const router = express.Router();
const { auth, admin } = require('../middleware/auth');
const { getReminderStats, getReminders, getReminderEmailPreview } = require('../services/reminderService');

// Reminders contain personal data: administrators only.
router.use(auth, admin);

/**
 * GET /api/admin/reminders/stats
 * Get reminder statistics (pending, sent, failed counts)
 */
router.get('/stats', async (req, res) => {
    try {
        const stats = await getReminderStats();
        res.json(stats);
    } catch (error) {
        console.error('Error getting reminder stats:', error);
        res.status(500).json({ error: 'Error fetching reminder stats' });
    }
});

/**
 * GET /api/admin/reminders/:id/email
 * Get email preview for a specific reminder
 */
router.get('/:id/email', async (req, res) => {
    try {
        const { id } = req.params;
        const emailPreview = await getReminderEmailPreview(parseInt(id));

        if (!emailPreview) {
            return res.status(404).json({ error: 'Reminder not found' });
        }

        res.json(emailPreview);
    } catch (error) {
        console.error('Error getting email preview:', error);
        res.status(500).json({ error: 'Error fetching email preview' });
    }
});

/**
 * GET /api/admin/reminders
 * Get list of reminders with optional status filter
 * Query params: status (pending|sent|failed), limit (default 50)
 */
router.get('/', async (req, res) => {
    try {
        const { status, limit = 50 } = req.query;
        const reminders = await getReminders(status || null, parseInt(limit));
        res.json(reminders);
    } catch (error) {
        console.error('Error getting reminders:', error);
        res.status(500).json({ error: 'Error fetching reminders' });
    }
});

module.exports = router;


