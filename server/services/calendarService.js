const { google } = require('googleapis');
const path = require('path');
const {
    MADRID_TIME_ZONE, getMadridDateTime, getMadridDayStart, getTariffCatalog, priceSession
} = require('./tariffService');

// Configure Auth using GoogleAuth (works more reliably)
const SCOPES = ['https://www.googleapis.com/auth/calendar.readonly'];

// Create auth configuration based on environment
// In production (Render), use GOOGLE_CREDENTIALS env var
// In development, use credentials.json file
let authConfig;

if (process.env.GOOGLE_CREDENTIALS) {
    // Production: parse credentials from environment variable
    const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
    authConfig = {
        credentials: credentials,
        scopes: SCOPES,
    };
} else {
    // Development: use credentials.json file
    authConfig = {
        keyFile: path.join(__dirname, '..', 'credentials.json'),
        scopes: SCOPES,
    };
}

const auth = new google.auth.GoogleAuth(authConfig);

/**
 * Get weeks of a given month
 */
const getWeeksOfMonth = (year, month) => {
    const weeks = [];
    const currentDate = new Date(Date.UTC(year, month, 1));
    const lastDay = new Date(Date.UTC(year, month + 1, 0));
    currentDate.setUTCDate(currentDate.getUTCDate() - ((currentDate.getUTCDay() + 6) % 7));

    while (currentDate <= lastDay) {
        const weekEnd = new Date(currentDate);
        weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
        const nextWeek = new Date(weekEnd);
        nextWeek.setUTCDate(nextWeek.getUTCDate() + 1);

        weeks.push({
            weekNumber: weeks.length + 1,
            start: getMadridDayStart(currentDate.toISOString().slice(0, 10)),
            end: new Date(getMadridDayStart(nextWeek.toISOString().slice(0, 10)).getTime() - 1),
            label: `${currentDate.getUTCDate()}-${weekEnd.getUTCDate()} ${getMonthName(weekEnd.getUTCMonth())}`
        });

        currentDate.setUTCDate(currentDate.getUTCDate() + 7);
    }

    return weeks;
};

const getMonthName = (monthIndex) => {
    const months = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    return months[monthIndex];
};

// Google Calendar Colors (ID -> Hex)
const GOOGLE_COLORS = {
    '1': '#7986cb', // Lavender (Miriam)
    '2': '#33b679', // Sage (Lucía)
    '3': '#8e24aa', // Grape (Cèlia)
    '4': '#e67c73', // Flamingo (Sonia, Patri, Mariana)
    '5': '#f6c026', // Banana (Sara)
    '6': '#f4511e', // Tangerine (Eli)
    '7': '#039be5', // Peacock (Yaiza)
    '8': '#616161', // Graphite (Mónica)
    '9': '#3f51b5', // Blueberry (Joan)
    '10': '#0b8043', // Basil (Christian)
    '11': '#d50000', // Tomato (Anna)
};

// Legacy/Manual aliases that can't be easily inferred
const MANUAL_ALIASES = {
    'chris': 'Christian Ayuste',
    'moni': 'Mónica Vidal',
    'patri': 'Patri', // If 'Patri' is not the full name in DB
    'eli': 'Elisabet Vidal',
};

const pool = require('../config/db');

/**
 * Fetch therapists from DB and build a detection map
 * Returns: { 'slug': {id, name, colorId, color}, ... }
 */
const getTherapistMap = async () => {
    try {
        const result = await pool.query('SELECT id, full_name, calendar_color_id, calendar_alias FROM therapists WHERE is_active = true OR id IN (SELECT therapist_id FROM users)');
        const map = Object.create(null);
        const priorities = Object.create(null);

        // Helper to add entry
        const addEntry = (key, therapist, priority) => {
            const normalizedKey = normalizeText(key);
            if (!normalizedKey) return;
            if (priorities[normalizedKey] > priority) return;
            if (priorities[normalizedKey] === priority && map[normalizedKey]?.id !== therapist.id) {
                map[normalizedKey] = null;
                return;
            }

            priorities[normalizedKey] = priority;
            map[normalizedKey] = {
                id: therapist.id,
                name: therapist.full_name,
                colorId: String(therapist.calendar_color_id || '8'), // Default to graphite
                color: GOOGLE_COLORS[String(therapist.calendar_color_id)] || '#616161'
            };
        };

        result.rows.forEach(t => {
            // 0. Primary Alias (User defined) - Highest priority (override others if needed)
            if (t.calendar_alias) {
                addEntry(t.calendar_alias, t, 3);
            }

            // 1. Full name
            addEntry(t.full_name, t, 2);

            // 2. First name (e.g., "Mariana")
            const firstName = t.full_name.split(' ')[0];
            if (firstName.length > 2) {
                addEntry(firstName, t, 1);
            }

            // 3. Manual aliases support
            // Reverse lookup: check if this therapist matches any manual alias target
            Object.entries(MANUAL_ALIASES).forEach(([alias, targetName]) => {
                if (normalizeText(t.full_name) === normalizeText(targetName) ||
                    t.full_name.includes(targetName)) {
                    addEntry(alias, t, 2);
                }
            });
        });

        return map;
    } catch (error) {
        console.error('Error building therapist map:', error.code || error.name);
        throw new Error('No se pudo cargar la asignación de terapeutas en Calendar.');
    }
};


/**
 * Normalize text by removing accents for comparison
 */
const normalizeText = (text) => {
    if (!text) return '';
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
};

/**
 * Detect therapist from event title using /nombre/ format or plain name
 * Requires a therapistMap (built from DB). If not provided, returns unknown.
 */
const detectTherapist = (title, therapistMap = {}) => {
    const unassigned = { id: null, name: 'Sin asignar', colorId: 'default', color: '#e0e0e0' };
    const normalizedTitle = normalizeText(title);

    // Priority 1: Extract text between slashes: /nombre/
    const match = title.match(/\/([^/]+)\//);

    if (match) {
        const key = normalizeText(match[1]);
        return Object.hasOwn(therapistMap, key) ? therapistMap[key] || unassigned : unassigned;
    }

    // Priority 2: Search for therapist keys anywhere in the title
    // Sort keys by length descending to match "Maria Jose" before "Maria"
    const keys = Object.keys(therapistMap).sort((a, b) => b.length - a.length);

    const matches = [];
    for (const key of keys) {
        // Skip very short keys to avoid false positives (e.g. "a", "el")
        if (key.length < 3) continue;

        // Create a pattern that matches the key as a separate word
        // \b matches word boundaries
        const literalKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp(`\\b${literalKey}\\b`, 'i');
        if (pattern.test(normalizedTitle)) {
            const therapist = therapistMap[key];
            if (therapist && !matches.some(match => match.id === therapist.id)) matches.push(therapist);
        }
    }

    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return unassigned;

    // No therapist detected
    return unassigned;
};

// Ownership already recorded for an event: a registered payment or an issued invoice.
// It is only evidence when every record names the same person.
const loadRecordedOwners = async events => {
    const ids = events.map(event => event.id).filter(Boolean);
    if (!ids.length) return new Map();
    const { rows } = await pool.query(`
        WITH evidence AS (
            SELECT event_id, therapist_id FROM session_payments
            WHERE event_id = ANY($1::text[]) AND therapist_id IS NOT NULL
            UNION
            SELECT item->>'id', invoice.therapist_id
            FROM invoice_submissions invoice
            CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(invoice.invoice_snapshot->'sessions') = 'array'
                    THEN invoice.invoice_snapshot->'sessions' ELSE '[]'::jsonb END) item
            WHERE item->>'id' = ANY($1::text[])
        ), unanimous AS (
            SELECT event_id, MIN(therapist_id) AS therapist_id
            FROM evidence GROUP BY event_id HAVING COUNT(DISTINCT therapist_id) = 1
        )
        SELECT unanimous.event_id, t.id, t.full_name, t.calendar_color_id
        FROM unanimous JOIN therapists t ON t.id = unanimous.therapist_id
    `, [ids]);
    return new Map(rows.map(row => [row.event_id, {
        id: row.id,
        name: row.full_name,
        colorId: String(row.calendar_color_id || '8'),
        color: GOOGLE_COLORS[String(row.calendar_color_id)] || '#616161'
    }]));
};

const describeCalendarEvent = (event, catalog, therapistMap, recordedOwners) => {
    if (!event.start?.dateTime || !event.end?.dateTime || event.status === 'cancelled') return null;

    const title = event.summary || '';
    const startTime = new Date(event.start.dateTime);
    const endTime = new Date(event.end.dateTime);
    const durationMinutes = Math.round((endTime - startTime) / 60000);
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return null;

    const start = getMadridDateTime(startTime);
    const end = getMadridDateTime(endTime);
    // The title decides. When it cannot, an existing record keeps the session with
    // its owner; without one the session stays unassigned, pending review.
    const named = detectTherapist(title, therapistMap);
    const therapist = named.id ? named : recordedOwners?.get(event.id) ?? named;
    const isLibre = isNonBillable(title);
    const isManagement = therapist.id === 1 || title.toLowerCase().includes('anna');
    const { serviceType, tariff } = priceSession(catalog, event, durationMinutes, start.date);

    return {
        id: event.id,
        title: title || 'Sin título',
        start: event.start.dateTime,
        end: event.end.dateTime,
        date: start.date,
        startTime: start.time,
        endTime: end.time,
        durationMinutes,
        serviceType,
        serviceTypeId: isLibre || isManagement ? null : tariff?.session_type_id ?? null,
        pricingId: isLibre || isManagement ? null : tariff?.pricing_id ?? null,
        price: isLibre || isManagement ? 0 : tariff?.price ?? null,
        isLibre,
        isManagement,
        colorId: therapist.colorId,
        therapistId: therapist.id,
        therapistName: therapist.name,
        therapistColor: therapist.color,
        dayOfWeek: startTime.toLocaleDateString('es-ES', { weekday: 'long', timeZone: MADRID_TIME_ZONE }),
    };
};

const getSessions = async (calendarId, startDate, endDate, colorId = null) => {
    const [events, therapistMap, catalog] = await Promise.all([
        getRawEvents(startDate, endDate, calendarId), getTherapistMap(), getTariffCatalog()
    ]);
    const selected = events
        .filter(event => colorId === null || (event.colorId || 'default') === String(colorId))
        .filter(event => new Date(event.start?.dateTime) >= startDate && new Date(event.start?.dateTime) < endDate);
    const owners = await loadRecordedOwners(selected);
    return selected
        .map(event => describeCalendarEvent(event, catalog, therapistMap, owners))
        .filter(session => session && !session.isManagement)
        .map(session => ({ ...session, startTime: session.startTime.slice(0, 5), endTime: session.endTime.slice(0, 5) }));
};

const getSessionById = async (calendarId, eventId) => {
    const [authClient, therapistMap, catalog] = await Promise.all([auth.getClient(), getTherapistMap(), getTariffCatalog()]);
    const calendar = google.calendar({ version: 'v3', auth: authClient });
    try {
        const { data } = await calendar.events.get({ calendarId, eventId });
        const session = describeCalendarEvent(data, catalog, therapistMap, await loadRecordedOwners([data]));
        return session?.isManagement ? null : session;
    } catch (error) {
        if ([404, 410].includes(error.code)) return null;
        throw new Error('No se pudo consultar la sesión en Calendar.');
    }
};

/**
 * Get sessions grouped by therapist for a week
 */
const getWeeklySummary = async (calendarId, startDate, endDate, therapists) => {
    // getSessions handles the map loading internally
    const sessions = await getSessions(calendarId, startDate, endDate);

    // Group sessions by therapist (using therapistId/therapistName from /nombre/ detection)
    const byTherapist = {};
    let totalSessions = 0;
    let totalAmount = 0;

    sessions.forEach(session => {
        const key = session.therapistId || 'unassigned';

        if (!byTherapist[key]) {
            byTherapist[key] = {
                therapistId: session.therapistId,
                therapistName: session.therapistName,
                colorId: session.colorId,
                color: session.therapistColor,
                sessions: [],
                totalSessions: 0,
                totalMinutes: 0,
                totalAmount: 0,
            };
        }

        byTherapist[key].sessions.push(session);
        byTherapist[key].totalSessions++;
        byTherapist[key].totalMinutes += session.durationMinutes;
        byTherapist[key].totalAmount += session.price;

        totalSessions++;
        totalAmount += session.price;
    });

    return {
        period: { start: startDate, end: endDate },
        byTherapist: Object.values(byTherapist),
        summary: {
            totalSessions,
            totalAmount,
            totalHours: sessions.reduce((sum, s) => sum + s.durationMinutes, 0) / 60
        }
    };
};

/**
 * Check if event is non-billable (libre/anulada)
 */
const isNonBillable = (title) => {
    const lower = (title || '').toLowerCase();
    return lower.includes('libre') || lower.includes('anulada') || lower.includes('no disponible');
};

/**
 * Get raw events from Google Calendar (no processing)
 */
const getRawEvents = async (startDate, endDate, calendarId = 'esencialmentepsicologia@gmail.com') => {
    try {
        const authClient = await auth.getClient();
        const calendar = google.calendar({ version: 'v3', auth: authClient });

        const events = [];
        let pageToken;
        do {
            const { data } = await calendar.events.list({
                calendarId,
                timeMin: startDate.toISOString(),
                timeMax: endDate.toISOString(),
                singleEvents: true,
                orderBy: 'startTime',
                maxResults: 2500,
                pageToken,
            });
            events.push(...(data.items || []));
            pageToken = data.nextPageToken;
        } while (pageToken);

        return events;
    } catch (error) {
        console.error('Error fetching raw events:', error.code || error.name);
        throw new Error('No se pudieron consultar las sesiones en Calendar.');
    }
};

module.exports = {
    getSessions,
    getSessionById,
    getWeeklySummary,
    getWeeksOfMonth,
    describeCalendarEvent,
    loadRecordedOwners,
    detectTherapist,
    getTherapistMap, // Export so other services can use it
    getRawEvents,
    isNonBillable,
};
