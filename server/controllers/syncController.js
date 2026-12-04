/**
 * Session Sync Controller
 * Endpoints para sincronizar y gestionar sesiones
 */

const { syncEvents, syncCurrentYear, syncCurrentMonth, syncLastDays } = require('../services/sessionSyncService');
const { pool } = require('../config/db');
const { getTariffCatalog, priceSession } = require('../services/tariffService');
const { applyBillingPrice } = require('../services/billingAmounts');

/**
 * Sincronizar sesiones del año actual
 */
exports.syncYear = async (req, res) => {
    try {
        const stats = await syncCurrentYear();
        res.json({
            success: true,
            message: 'Sincronización del año completada',
            stats
        });
    } catch (error) {
        console.error('Sync year error:', error);
        res.status(500).json({ message: 'Error en sincronización', error: error.message });
    }
};

/**
 * Sincronizar sesiones del mes actual
 */
exports.syncMonth = async (req, res) => {
    try {
        const stats = await syncCurrentMonth();
        res.json({
            success: true,
            message: 'Sincronización del mes completada',
            stats
        });
    } catch (error) {
        console.error('Sync month error:', error);
        res.status(500).json({ message: 'Error en sincronización', error: error.message });
    }
};

/**
 * Sincronizar últimos N días (default 30)
 */
exports.syncRecent = async (req, res) => {
    try {
        const days = parseInt(req.query.days) || 30;
        const stats = await syncLastDays(days);
        res.json({
            success: true,
            message: `Sincronización de los últimos ${days} días completada`,
            stats
        });
    } catch (error) {
        console.error('Sync recent error:', error);
        res.status(500).json({ message: 'Error en sincronización', error: error.message });
    }
};

/**
 * Sincronizar rango personalizado
 */
exports.syncRange = async (req, res) => {
    try {
        const { startDate, endDate } = req.body;

        if (!startDate || !endDate) {
            return res.status(400).json({ message: 'startDate y endDate son requeridos' });
        }

        const start = new Date(startDate);
        const end = new Date(endDate);

        const stats = await syncEvents(start, end);
        res.json({
            success: true,
            message: 'Sincronización completada',
            stats
        });
    } catch (error) {
        console.error('Sync range error:', error);
        res.status(500).json({ message: 'Error en sincronización', error: error.message });
    }
};

/**
 * Obtener estadísticas de sincronización
 */
exports.getSyncStats = async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT 
                COUNT(*) as total_sessions,
                COUNT(*) FILTER (WHERE is_billable = true) as billable_sessions,
                COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled_sessions,
                COUNT(DISTINCT therapist_id) as therapists_with_sessions,
                COUNT(DISTINCT patient_id) as unique_patients,
                MIN(session_date) as earliest_session,
                MAX(session_date) as latest_session,
                MAX(synced_at) as last_sync
            FROM sessions
        `);

        const patientsCount = await pool.query('SELECT COUNT(*) as total FROM patients');

        res.json({
            sessions: result.rows[0],
            patients: {
                total: parseInt(patientsCount.rows[0].total)
            }
        });
    } catch (error) {
        console.error('Get sync stats error:', error);
        res.status(500).json({ message: 'Error obteniendo estadísticas' });
    }
};

// Sessions that follow the catalog are priced with the tariffs in force now,
// so an administration change shows without waiting for the next Calendar sync.
const summarizeMonths = (rows, catalog) => {
    const groups = new Map();
    for (const row of rows) {
        const key = `${row.owner_id}-${row.month}`;
        const group = groups.get(key) || {
            therapist_id: row.owner_id, therapist_name: row.therapist_name, month: row.month,
            total_sessions: 0, billable_sessions: 0, cancelled_sessions: 0,
            total_minutes: 0, total_revenue: 0, paid_amount: 0
        };
        groups.set(key, group);
        group.total_sessions++;
        if (row.status === 'cancelled') {
            group.cancelled_sessions++;
            continue;
        }
        group.billable_sessions++;
        group.total_minutes += row.duration_minutes || 0;
        const event = {
            summary: row.title,
            extendedProperties: { private: { session_type: row.session_type } }
        };
        const price = row.follows_tariff
            ? priceSession(catalog, event, row.duration_minutes, row.civil_date).tariff?.price ?? null
            : null;
        const priced = applyBillingPrice({ price }, {
            ...row,
            stored_session_price: row.follows_tariff ? null : row.synced_price
        });
        if (row.payment_type !== 'cancelled') group.total_revenue += Math.round((priced.price ?? 0) * 100);
        group.paid_amount += Math.round((priced.paidAmount ?? 0) * 100);
    }
    return [...groups.values()]
        .map(group => ({ ...group, total_revenue: group.total_revenue / 100, paid_amount: group.paid_amount / 100 }))
        .sort((a, b) => b.month - a.month || a.therapist_name.localeCompare(b.therapist_name));
};

/**
 * Obtener resumen de facturación mensual
 */
exports.getMonthlyBilling = async (req, res) => {
    try {
        const { year } = req.query;
        const targetYear = parseInt(year) || new Date().getFullYear();

        const [rows, catalog] = await Promise.all([
            pool.query(`
                SELECT s.id AS row_id, s.therapist_id AS owner_id, t.full_name AS therapist_name,
                       EXTRACT(MONTH FROM s.session_date)::int AS month, s.session_date::text AS civil_date,
                       s.title, s.session_type, s.duration_minutes, s.status, s.price AS synced_price,
                       (s.uses_tariff AND s.price IS NOT DISTINCT FROM s.tariff_price) AS follows_tariff,
                       sp.payment_type, sp.amount, sp.original_price, sp.modified_price,
                       sp.billing_price_override, sp.billing_use_tariff, sp.billing_frozen_price
                FROM sessions s
                JOIN therapists t ON s.therapist_id = t.id
                LEFT JOIN session_payments sp ON s.google_event_id = sp.event_id AND s.therapist_id = sp.therapist_id
                WHERE s.session_date >= make_date($1, 1, 1) AND s.session_date < make_date($1 + 1, 1, 1)
                    AND s.is_billable = true
            `, [targetYear]),
            getTariffCatalog()
        ]);

        res.json({
            year: targetYear,
            data: summarizeMonths(rows.rows, catalog)
        });
    } catch (error) {
        console.error('Get monthly billing error:', error);
        res.status(500).json({ message: 'Error obteniendo facturación mensual' });
    }
};

/**
 * Obtener lista de pacientes
 */
exports.getPatients = async (req, res) => {
    try {
        const { search, limit = 50, offset = 0 } = req.query;

        let query = `
            SELECT p.*, 
                   COUNT(s.id) as session_count,
                   MAX(s.session_date) as last_session
            FROM patients p
            LEFT JOIN sessions s ON p.id = s.patient_id
        `;

        const params = [];

        if (search) {
            query += ' WHERE LOWER(p.full_name) LIKE LOWER($1)';
            params.push(`%${search}%`);
        }

        query += ' GROUP BY p.id ORDER BY p.full_name';
        query += ` LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
        params.push(limit, offset);

        const result = await pool.query(query, params);

        res.json({
            patients: result.rows
        });
    } catch (error) {
        console.error('Get patients error:', error);
        res.status(500).json({ message: 'Error obteniendo pacientes' });
    }
};

/**
 * Obtener sesiones de un paciente específico
 */
exports.getPatientSessions = async (req, res) => {
    try {
        const { patientId } = req.params;

        const result = await pool.query(`
            SELECT 
                s.*,
                t.full_name as therapist_name,
                sp.payment_type as payment_status
            FROM sessions s
            LEFT JOIN therapists t ON s.therapist_id = t.id
            LEFT JOIN session_payments sp ON s.google_event_id = sp.event_id
            WHERE s.patient_id = $1
            ORDER BY s.session_date DESC, s.start_time DESC
        `, [patientId]);

        res.json({
            sessions: result.rows
        });
    } catch (error) {
        console.error('Get patient sessions error:', error);
        res.status(500).json({ message: 'Error obteniendo sesiones del paciente' });
    }
};

/**
 * Obtener log de auditoría de pagos
 */
exports.getAuditLog = async (req, res) => {
    try {
        const { limit = 50, offset = 0 } = req.query;

        const result = await pool.query(`
            SELECT 
                al.*,
                u.username as user_username
            FROM payment_audit_log al
            LEFT JOIN users u ON al.user_id = u.id
            ORDER BY al.created_at DESC
            LIMIT $1 OFFSET $2
        `, [limit, offset]);

        const countResult = await pool.query('SELECT COUNT(*) FROM payment_audit_log');

        res.json({
            logs: result.rows,
            total: parseInt(countResult.rows[0].count)
        });
    } catch (error) {
        console.error('Get audit log error:', error);
        res.status(500).json({ message: 'Error obteniendo log de auditoría' });
    }
};

/**
 * Actualizar datos de un paciente
 */
exports.updatePatient = async (req, res) => {
    try {
        const { patientId } = req.params;
        const { email, phone, notes, preferred_payment_method } = req.body;

        const result = await pool.query(`
            UPDATE patients 
            SET 
                email = COALESCE($1, email),
                phone = COALESCE($2, phone),
                notes = COALESCE($3, notes),
                preferred_payment_method = COALESCE($4, preferred_payment_method),
                updated_at = NOW()
            WHERE id = $5
            RETURNING *
        `, [email, phone, notes, preferred_payment_method, patientId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Paciente no encontrado' });
        }

        res.json({
            success: true,
            patient: result.rows[0]
        });
    } catch (error) {
        console.error('Update patient error:', error);
        res.status(500).json({ message: 'Error actualizando paciente' });
    }
};
