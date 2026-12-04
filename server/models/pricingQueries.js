const { pool } = require('../config/db');
const { getMadridDate } = require('../services/tariffService');

const listPricing = async ({ id = null, admin = false } = {}, client = pool) => {
    const result = await client.query(`
        SELECT p.id, p.session_type_id, p.name, p.description, p.is_public, p.created_at, p.updated_at,
               st.name AS session_type_name, st.display_name AS session_type_display_name,
               rate.price, rate.duration, rate.is_active, rate.effective_from::text,
               CASE WHEN $3::boolean THEN (
                   SELECT jsonb_agg(to_jsonb(pr) - 'pricing_id' ORDER BY pr.effective_from)
                   FROM pricing_rates pr WHERE pr.pricing_id = p.id AND pr.effective_from > $1::date
               ) END AS scheduled_rates,
               CASE WHEN $3::boolean THEN (
                   SELECT jsonb_agg(to_jsonb(pr) - 'pricing_id' ORDER BY pr.effective_from DESC)
                   FROM pricing_rates pr WHERE pr.pricing_id = p.id AND pr.effective_from <= $1::date
               ) END AS pricing_history
        FROM pricing p
        JOIN session_types st ON st.id = p.session_type_id
        JOIN LATERAL (
            SELECT pr.* FROM pricing_rates pr
            WHERE pr.pricing_id = p.id AND ($3::boolean OR pr.effective_from <= $1::date)
            ORDER BY (pr.effective_from <= $1::date) DESC,
                     CASE WHEN pr.effective_from <= $1::date THEN pr.effective_from END DESC,
                     pr.effective_from ASC
            LIMIT 1
        ) rate ON true
        WHERE ($2::integer IS NULL OR p.id = $2) AND ($3::boolean OR (rate.is_active AND p.is_public))
        ORDER BY st.id, rate.duration, p.id
    `, [getMadridDate(), id, admin]);
    return result.rows;
};

const getPricingById = async (id) => (await listPricing({ id }))[0];

const slugify = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'servicio';

const validationError = (message) => Object.assign(new Error(message), { status: 400 });

const inTransaction = async (operation) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
};

const lockSessionType = async (client, { slug, serviceName, pricingId }) => {
    const existing = await client.query(`
        SELECT id FROM session_types
        WHERE CASE WHEN $1::integer IS NOT NULL THEN id = (SELECT session_type_id FROM pricing WHERE id = $1)
                   WHEN $2::varchar IS NOT NULL THEN LOWER(display_name) = LOWER($2)
                   ELSE name = $3 END
        ORDER BY id LIMIT 1 FOR UPDATE
    `, [pricingId, serviceName, slug]);
    if (existing.rows.length) return existing.rows[0].id;
    if (!serviceName) return null;

    const baseSlug = slugify(serviceName).slice(0, 46);
    for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = attempt === 0 ? baseSlug : `${baseSlug}_${attempt}`;
        const result = await client.query(`
            INSERT INTO session_types (name, display_name) VALUES ($1, $2)
            ON CONFLICT (name) DO NOTHING RETURNING id
        `, [candidate, serviceName]);
        if (result.rows.length) return result.rows[0].id;

        const concurrent = await client.query(
            'SELECT id FROM session_types WHERE name = $1 AND LOWER(display_name) = LOWER($2) FOR UPDATE',
            [candidate, serviceName]
        );
        if (concurrent.rows.length) return concurrent.rows[0].id;
    }
    throw validationError('No se pudo crear el servicio con ese nombre.');
};

const logChange = (client, actor, { kind, pricingId = null, duration = null, effectiveFrom = null, previous = null, next }) =>
    client.query(`
        INSERT INTO tariff_change_log
            (changed_by, changed_by_name, kind, pricing_id, rule_duration, effective_from, previous_value, new_value)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [actor?.id ?? null, actor?.username ?? actor?.email ?? null, kind, pricingId, duration, effectiveFrom,
        previous && JSON.stringify(previous), JSON.stringify(next)]);

// The version of an entry that a change dated `date` replaces.
const rateAt = async (client, id, date) => (await client.query(`
    SELECT price, duration, is_active, effective_from::text FROM pricing_rates WHERE pricing_id = $1
    ORDER BY (effective_from <= $2::date) DESC,
             CASE WHEN effective_from <= $2::date THEN effective_from END DESC,
             effective_from ASC
    LIMIT 1
`, [id, date])).rows[0];

const rateValue = rate => rate && { price: Number(rate.price), duration: Number(rate.duration), isActive: rate.is_active };

const writeRate = async (client, actor, id, effectiveFrom, price, duration, isActive, previous) => {
    const next = rateValue({ price, duration, is_active: isActive });
    // Saving the values already in force must not add a version or a history entry.
    if (previous && JSON.stringify(rateValue(previous)) === JSON.stringify(next) &&
        previous.effective_from <= effectiveFrom) return;
    await client.query(`
        INSERT INTO pricing_rates (pricing_id, effective_from, price, duration, is_active)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (pricing_id, effective_from) DO UPDATE
        SET price = EXCLUDED.price, duration = EXCLUDED.duration, is_active = EXCLUDED.is_active
    `, [id, effectiveFrom, price, duration, isActive]);
    await logChange(client, actor, {
        kind: 'rate', pricingId: id, effectiveFrom, previous: rateValue(previous) ?? null, next
    });
};

const checkOverlap = async (client, serviceId, pricingId) => {
    const conflicts = await client.query(`
        WITH periods AS (
            SELECT r.*, daterange(effective_from, LEAD(effective_from) OVER
                (PARTITION BY pricing_id ORDER BY effective_from), '[)') AS validity
            FROM pricing_rates r JOIN pricing p ON p.id = r.pricing_id
            WHERE p.session_type_id = $1
        )
        SELECT 1 FROM periods a JOIN periods b ON a.pricing_id <> b.pricing_id
        WHERE a.pricing_id = $2 AND a.is_active AND b.is_active
          AND a.duration = b.duration AND a.validity && b.validity
        LIMIT 1
    `, [serviceId, pricingId]);
    if (conflicts.rowCount) throw validationError('Ya existe una tarifa activa para el mismo servicio y duración durante ese periodo.');
};

const createPricing = async (client, actor, { session_type, new_service_name, name, price, duration, description, is_active, is_public, effective_from }) => {
    const serviceId = await lockSessionType(client, { slug: session_type, serviceName: new_service_name });
    if (!serviceId) throw validationError('El servicio seleccionado no existe.');
    const active = is_active ?? true;
    const visible = is_public ?? true;
    const result = await client.query(`
        INSERT INTO pricing (session_type_id, name, price, duration, description, is_active, is_public)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id
    `, [serviceId, name, price, duration, description ?? '', active && visible, visible]);
    const id = result.rows[0].id;
    await writeRate(client, actor, id, effective_from, price, duration, active);
    await checkOverlap(client, serviceId, id);
    return (await listPricing({ id, admin: true }, client))[0];
};

const changePricing = async (client, actor, id, updates, archive = false) => {
    const serviceId = await lockSessionType(client, { pricingId: id });
    if (!serviceId) return null;
    const { effective_from, price, duration, is_active, is_public, name, description } = updates;

    if (archive || [price, duration, is_active].some(value => value !== undefined)) {
        const previous = await rateAt(client, id, effective_from);
        await writeRate(client, actor, id, effective_from, price ?? previous.price, duration ?? previous.duration,
            archive ? false : is_active ?? previous.is_active, previous);
        if (archive) {
            await client.query('UPDATE pricing_rates SET is_active = false WHERE pricing_id = $1 AND effective_from > $2', [id, effective_from]);
        }
        await checkOverlap(client, serviceId, id);
    }

    if (is_public !== undefined) {
        const current = (await client.query('SELECT is_public FROM pricing WHERE id = $1', [id])).rows[0];
        if (current.is_public !== is_public) {
            await client.query('UPDATE pricing SET is_public = $2, is_active = $2 WHERE id = $1', [id, is_public]);
            await logChange(client, actor, {
                kind: 'visibility', pricingId: id, previous: { isPublic: current.is_public }, next: { isPublic: is_public }
            });
        }
    }

    await client.query(`
        UPDATE pricing SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at = NOW()
        WHERE id = $1
    `, [id, name, description]);
    return (await listPricing({ id, admin: true }, client))[0];
};

const listRules = async (client = pool) => (await client.query(`
    SELECT r.duration, r.effective_from::text, r.pricing_id, p.name AS pricing_name,
           st.display_name AS service_name, rate.price, rate.duration AS tariff_duration, rate.is_active,
           r.effective_from <= $1::date AND r.effective_from = MAX(r.effective_from)
               FILTER (WHERE r.effective_from <= $1::date) OVER (PARTITION BY r.duration) AS in_force
    FROM pricing_assignment_rules r
    LEFT JOIN pricing p ON p.id = r.pricing_id
    LEFT JOIN session_types st ON st.id = p.session_type_id
    LEFT JOIN LATERAL (
        SELECT pr.price, pr.duration, pr.is_active FROM pricing_rates pr
        WHERE pr.pricing_id = r.pricing_id AND pr.effective_from <= GREATEST(r.effective_from, $1::date)
        ORDER BY pr.effective_from DESC LIMIT 1
    ) rate ON true
    ORDER BY r.duration, r.effective_from
`, [getMadridDate()])).rows;

const saveRule = async (client, actor, { duration, pricing_id, effective_from }) => {
    await client.query('SELECT pg_advisory_xact_lock(617341, $1::integer)', [duration]);
    if (pricing_id !== null) {
        const rate = (await client.query(`
            SELECT duration, is_active FROM pricing_rates
            WHERE pricing_id = $1 AND effective_from <= $2 ORDER BY effective_from DESC LIMIT 1
        `, [pricing_id, effective_from])).rows[0];
        if (!rate?.is_active || rate.duration !== duration) {
            throw validationError('La tarifa elegida debe estar activa en esa fecha y tener la misma duración que la regla.');
        }
    }
    const previous = (await client.query(`
        SELECT pricing_id, effective_from::text FROM pricing_assignment_rules
        WHERE duration = $1 AND effective_from <= $2 ORDER BY effective_from DESC LIMIT 1
    `, [duration, effective_from])).rows[0];
    if (previous && previous.pricing_id === pricing_id) return { duration, pricing_id, effective_from };
    await client.query(`
        INSERT INTO pricing_assignment_rules (duration, effective_from, pricing_id) VALUES ($1, $2, $3)
        ON CONFLICT (duration, effective_from) DO UPDATE SET pricing_id = EXCLUDED.pricing_id
    `, [duration, effective_from, pricing_id]);
    await logChange(client, actor, {
        kind: 'rule', pricingId: pricing_id, duration, effectiveFrom: effective_from,
        previous: previous ? { pricingId: previous.pricing_id } : null, next: { pricingId: pricing_id }
    });
    return { duration, pricing_id, effective_from };
};

const listHistory = async (client = pool) => (await client.query(`
    SELECT l.id, l.changed_at, l.changed_by_name, l.kind, l.effective_from::text, l.rule_duration,
           l.previous_value, l.new_value, p.name AS pricing_name,
           previous.name AS previous_rule_tariff, next.name AS new_rule_tariff
    FROM tariff_change_log l
    LEFT JOIN pricing p ON p.id = l.pricing_id
    LEFT JOIN pricing previous ON l.kind = 'rule' AND previous.id = (l.previous_value->>'pricingId')::integer
    LEFT JOIN pricing next ON l.kind = 'rule' AND next.id = (l.new_value->>'pricingId')::integer
    ORDER BY l.id DESC
    LIMIT 200
`)).rows;

const applyChange = (client, actor, change) => {
    if (change.type === 'create') return createPricing(client, actor, change.updates);
    if (change.type === 'rule') return saveRule(client, actor, change.updates);
    return changePricing(client, actor, change.id, change.updates, change.type === 'archive');
};

const saveChange = (actor, change) => inTransaction(client => applyChange(client, actor, change));

// Runs a change inside a transaction that is always rolled back, to read the
// catalog it would produce.
const simulateChange = async (actor, change, readCatalog) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const before = await readCatalog(client);
        const result = await applyChange(client, actor, change);
        return { before, after: await readCatalog(client), found: result !== null };
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
};

const updatePricing = (id, updates, actor) => saveChange(actor, { type: 'update', id, updates });
const deletePricing = (id, actor) =>
    saveChange(actor, { type: 'archive', id, updates: { effective_from: getMadridDate() } });

module.exports = {
    listPricing, getPricingById, createPricing: (updates, actor) => saveChange(actor, { type: 'create', updates }),
    updatePricing, deletePricing, listRules, listHistory, saveChange, simulateChange
};
