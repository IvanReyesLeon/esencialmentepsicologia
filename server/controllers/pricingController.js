const {
    listPricing, getPricingById, deletePricing, listRules, listHistory, saveChange, simulateChange
} = require('../models/pricingQueries');
const { getMadridDate, isCalendarDate, getTariffCatalog } = require('../services/tariffService');
const { computeImpact, impactToken } = require('../services/tariffImpact');

const EARLIEST_EFFECTIVE_DATE = '2000-01-01';
const validEffectiveDate = value => isCalendarDate(value) && value >= EARLIEST_EFFECTIVE_DATE;

const validId = value => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 2147483647;

const validatePricing = (body, creating) => {
    const { session_type, new_service_name, name, price, duration, description, is_active, is_public, effective_from } = body || {};
    const validName = typeof name === 'string' && !!name.trim() && name.length <= 150;
    const validPrice = ['number', 'string'].includes(typeof price) && /^\d{1,8}(?:\.\d{1,2})?$/.test(String(price));
    const validDuration = ['number', 'string'].includes(typeof duration) && /^\d+$/.test(String(duration)) && Number(duration) > 0 && Number(duration) <= 2147483647;
    if (creating && (!new_service_name && !session_type || !validName || !validPrice || !validDuration)) {
        return { error: 'El nombre, el servicio, el precio y la duración son obligatorios.' };
    }
    if ((name !== undefined && !validName) || (description !== undefined && typeof description !== 'string')) {
        return { error: 'Comprueba el nombre y la descripción de la tarifa.' };
    }
    if ((price !== undefined && !validPrice) || (duration !== undefined && !validDuration) || (is_active !== undefined && typeof is_active !== 'boolean') ||
        (is_public !== undefined && typeof is_public !== 'boolean')) {
        return { error: 'Comprueba el precio, la duración y el estado de la tarifa.' };
    }
    if ((new_service_name !== undefined && new_service_name !== '' && (typeof new_service_name !== 'string' || !new_service_name.trim() || new_service_name.length > 100)) ||
        (session_type !== undefined && (typeof session_type !== 'string' || session_type.length > 50))) {
        return { error: 'Comprueba el nombre del servicio.' };
    }
    if (effective_from !== undefined && !validEffectiveDate(effective_from)) {
        return { error: 'Selecciona una fecha de entrada en vigor válida.' };
    }
    return { updates: {
        session_type, new_service_name: new_service_name?.trim() || null, name: name?.trim(),
        price, duration, description, is_active, is_public, effective_from: effective_from ?? getMadridDate()
    } };
};

const validateRule = (body) => {
    const { duration, pricing_id, effective_from } = body || {};
    const minutes = Number(duration);
    const id = pricing_id === null || pricing_id === '' ? null : Number(pricing_id);
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 1440 || pricing_id === undefined ||
        (id !== null && !validId(String(id))) ||
        (effective_from !== undefined && !validEffectiveDate(effective_from))) {
        return { error: 'Indica la duración, la tarifa asignada y la fecha de entrada en vigor.' };
    }
    return { updates: { duration: minutes, pricing_id: id, effective_from: effective_from ?? getMadridDate() } };
};

// Turns a request into the change it describes, validated.
const buildChange = (type, id, body) => {
    if (type === 'rule') {
        const { error, updates } = validateRule(body);
        return error ? { error } : { change: { type, updates } };
    }
    if (type !== 'create' && !(type === 'update' && validId(String(id)))) return { error: 'Cambio de tarifa no válido.' };
    const { error, updates } = validatePricing(body, type === 'create');
    if (error) return { error };
    return { change: type === 'create' ? { type, updates } : { type, id: Number(id), updates } };
};

const isRetroactive = ({ type, updates }) => updates.effective_from < getMadridDate() &&
    (type !== 'update' || [updates.price, updates.duration, updates.is_active].some(value => value !== undefined));

const previewImpact = async (actor, change) => {
    const { before, after, found } = await simulateChange(actor, change, getTariffCatalog);
    if (!found) return null;
    const impact = await computeImpact({ before, after, from: change.updates.effective_from });
    return { ...impact, token: impactToken(change, impact) };
};

// A change dated in the past is saved only with the token of the impact that
// administration has just reviewed.
const commitChange = async (req, res, type) => {
    try {
        const { error, change } = buildChange(type, req.params.id, req.body);
        if (error) return res.status(400).json({ message: error });
        if (isRetroactive(change)) {
            const impact = await previewImpact(req.user, change);
            if (!impact) return res.status(404).json({ message: 'Tarifa no encontrada.' });
            if (req.body.impact_token !== impact.token) {
                return res.status(409).json({
                    message: 'Este cambio tiene efecto retroactivo. Revisa su impacto antes de confirmarlo.', impact
                });
            }
        }
        const result = await saveChange(req.user, change);
        if (!result) return res.status(404).json({ message: 'Tarifa no encontrada.' });
        res.json(result);
    } catch (error) {
        handleError(res, error);
    }
};

exports.previewChange = async (req, res) => {
    try {
        const { type, id, data } = req.body || {};
        const { error, change } = buildChange(type, id, data);
        if (error) return res.status(400).json({ message: error });
        const impact = await previewImpact(req.user, change);
        if (!impact) return res.status(404).json({ message: 'Tarifa no encontrada.' });
        res.json({ ...impact, retroactive: isRetroactive(change) });
    } catch (error) {
        handleError(res, error);
    }
};

exports.getRules = async (req, res) => {
    try {
        res.json(await listRules());
    } catch (error) {
        handleError(res, error);
    }
};

exports.getHistory = async (req, res) => {
    try {
        res.json(await listHistory());
    } catch (error) {
        handleError(res, error);
    }
};

exports.saveRule = (req, res) => commitChange(req, res, 'rule');

const handleError = (res, error) => {
    if (error.status === 400) return res.status(400).json({ message: error.message });
    console.error('Pricing operation failed:', error.code || error.name);
    return res.status(500).json({ message: 'No se pudo completar la operación de tarifas.' });
};

exports.getAllPricing = async (req, res) => {
    try {
        res.json(await listPricing());
    } catch (error) {
        handleError(res, error);
    }
};

exports.getAdminPricing = async (req, res) => {
    try {
        res.json(await listPricing({ admin: true }));
    } catch (error) {
        handleError(res, error);
    }
};

exports.getPricing = async (req, res) => {
    try {
        const pricing = validId(req.params.id) && await getPricingById(req.params.id);
        if (!pricing) return res.status(404).json({ message: 'Tarifa no encontrada.' });
        res.json(pricing);
    } catch (error) {
        handleError(res, error);
    }
};

exports.upsertPricing = (req, res) => commitChange(req, res, 'create');

exports.updatePricing = (req, res) => {
    if (!validId(req.params.id)) return res.status(404).json({ message: 'Tarifa no encontrada.' });
    return commitChange(req, res, 'update');
};

exports.deletePricing = async (req, res) => {
    try {
        const pricing = validId(req.params.id) && await deletePricing(req.params.id, req.user);
        if (!pricing) return res.status(404).json({ message: 'Tarifa no encontrada.' });
        res.json({ message: 'Tarifa archivada. Se conserva el historial de vigencia.' });
    } catch (error) {
        handleError(res, error);
    }
};
