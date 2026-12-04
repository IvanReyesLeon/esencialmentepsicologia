/**
 * Session Sync Service
 * Sincroniza eventos de Google Calendar con la base de datos local
 */

const { pool } = require('../config/db');
const { getRawEvents, getTherapistMap, describeCalendarEvent, loadRecordedOwners } = require('./calendarService');
const { getMadridDate, getMadridDayStart, getTariffCatalog } = require('./tariffService');

/**
 * Parsear el título del evento para extraer nombre del paciente
 * Quita patrones como /nombre/ que identifican al terapeuta
 */
const parsePatientName = (title) => {
    if (!title) return null;

    // Quitar el patrón /nombre/ que identifica al terapeuta
    const cleaned = title.replace(/\/[^\/]+\//g, '').replace(/\[servicio:\s*[^\]]+\]/gi, '').trim();

    // Quitar palabras comunes que no son nombres de pacientes
    const nonPatientPatterns = [
        /^libre$/i,
        /^supervision$/i,
        /^supervisión$/i,
        /^reunion$/i,
        /^reunión$/i,
        /^formacion$/i,
        /^formación$/i,
        /^vacaciones$/i,
        /^festivo$/i,
        /^baja$/i,
    ];

    for (const pattern of nonPatientPatterns) {
        if (pattern.test(cleaned)) {
            return null; // No es un paciente
        }
    }

    return cleaned || null;
};

/**
 * Buscar o crear un paciente por nombre
 */
const findOrCreatePatient = async (client, patientName) => {
    if (!patientName) return null;

    // Buscar paciente existente
    const existing = await client.query(
        'SELECT id FROM patients WHERE LOWER(full_name) = LOWER($1)',
        [patientName]
    );

    if (existing.rows.length > 0) {
        return existing.rows[0].id;
    }

    // Crear nuevo paciente
    const result = await client.query(
        'INSERT INTO patients (full_name) VALUES ($1) RETURNING id',
        [patientName]
    );

    return result.rows[0].id;
};

/**
 * Sincronizar eventos de un rango de fechas
 */
const syncEvents = async (startDate, endDate) => {
    const stats = {
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errors: 0,
        patientsCreated: 0
    };

    const [events, therapistMap, catalog] = await Promise.all([
        getRawEvents(startDate, endDate), getTherapistMap(), getTariffCatalog()
    ]);
    const recordedOwners = await loadRecordedOwners(events);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        for (const event of events) {
            stats.processed++;
            const session = describeCalendarEvent(event, catalog, therapistMap, recordedOwners);
            if (!session) {
                stats.skipped++;
                continue;
            }
            await client.query('SAVEPOINT sync_event');
            try {
                const { id, therapistId, date, startTime, endTime, durationMinutes, price, serviceType, pricingId } = session;
                const title = event.summary || '';
                const isBillable = !session.isLibre && !session.isManagement;
                const patientId = isBillable ? await findOrCreatePatient(client, parsePatientName(title)) : null;
                const status = new Date(event.end.dateTime) <= new Date() ? 'completed' : 'scheduled';

                const upsertResult = await client.query(`
                    INSERT INTO sessions (
                        google_event_id, therapist_id, patient_id, title,
                        session_date, start_time, end_time, duration_minutes,
                        price, is_billable, status, session_type, tariff_pricing_id, tariff_price, uses_tariff, synced_at
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $9, true, NOW())
                    ON CONFLICT (google_event_id) 
                    DO UPDATE SET
                        therapist_id = EXCLUDED.therapist_id,
                        patient_id = EXCLUDED.patient_id,
                        title = EXCLUDED.title,
                        session_date = EXCLUDED.session_date,
                        start_time = EXCLUDED.start_time,
                        end_time = EXCLUDED.end_time,
                        duration_minutes = EXCLUDED.duration_minutes,
                        session_type = EXCLUDED.session_type,
                        tariff_pricing_id = EXCLUDED.tariff_pricing_id,
                        tariff_price = EXCLUDED.tariff_price,
                        uses_tariff = sessions.uses_tariff AND sessions.price IS NOT DISTINCT FROM sessions.tariff_price,
                        price = CASE WHEN sessions.uses_tariff AND sessions.price IS NOT DISTINCT FROM sessions.tariff_price
                            THEN EXCLUDED.price ELSE sessions.price END,
                        is_billable = EXCLUDED.is_billable,
                        synced_at = NOW(),
                        updated_at = NOW()
                    RETURNING (xmax = 0) as is_insert
                `, [
                    id, therapistId, patientId, title,
                    date, startTime, endTime, durationMinutes,
                    price, isBillable, status, serviceType, pricingId
                ]);

                await client.query('RELEASE SAVEPOINT sync_event');
                if (upsertResult.rows[0].is_insert) {
                    stats.created++;
                } else {
                    stats.updated++;
                }

            } catch (eventError) {
                await client.query('ROLLBACK TO SAVEPOINT sync_event');
                await client.query('RELEASE SAVEPOINT sync_event');
                console.error('Error processing Calendar event:', eventError.code || eventError.name);
                stats.errors++;
            }
        }

        // Migrar datos de session_payments a la nueva estructura
        await client.query(`
            UPDATE session_payments sp
            SET session_id = s.id
            FROM sessions s
            WHERE sp.event_id = s.google_event_id
            AND sp.session_id IS NULL
        `);

        await client.query('COMMIT');

        console.log('✅ Sync completed:', stats);
        return stats;

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Sync failed:', error.code || error.name);
        throw error;
    } finally {
        client.release();
    }
};

/**
 * Sincronizar el año actual
 */
const syncCurrentYear = async () => {
    const year = Number(getMadridDate().slice(0, 4));
    return syncEvents(getMadridDayStart(`${year}-01-01`), getMadridDayStart(`${year + 1}-01-01`));
};

/**
 * Sincronizar el mes actual
 */
const syncCurrentMonth = async () => {
    const monthStart = `${getMadridDate().slice(0, 7)}-01`;
    const nextMonth = new Date(`${monthStart}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    return syncEvents(getMadridDayStart(monthStart), getMadridDayStart(nextMonth.toISOString().slice(0, 10)));
};

/**
 * Sincronizar los últimos N días
 */
const syncLastDays = async (days = 30) => {
    const now = new Date();
    const startDate = new Date(`${getMadridDate(now)}T00:00:00Z`);
    startDate.setUTCDate(startDate.getUTCDate() - days);
    return syncEvents(getMadridDayStart(startDate.toISOString().slice(0, 10)), now);
};

module.exports = {
    syncEvents,
    syncCurrentYear,
    syncCurrentMonth,
    syncLastDays,
    parsePatientName,
    findOrCreatePatient
};
