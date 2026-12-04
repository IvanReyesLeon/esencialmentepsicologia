const MADRID_TIME_ZONE = 'Europe/Madrid';
const madridDateTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: MADRID_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

const getMadridDateTime = value => {
    const [date, time] = madridDateTime.format(new Date(value)).split(' ');
    return { date, time };
};

const isCalendarDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const getMadridDate = (value = new Date()) => isCalendarDate(value) ? value : getMadridDateTime(value).date;

const getMadridDayStart = value => {
    const isoDate = getMadridDate(value);
    const midnight = new Date(`${isoDate}T00:00:00Z`);
    const { date, time } = getMadridDateTime(midnight);
    const offset = new Date(`${date}T${time}Z`) - midnight;
    return new Date(midnight.getTime() - offset);
};

const getTariffCatalog = async (client = require('../config/db').pool) => {
    const rates = await client.query(`
        SELECT pr.pricing_id, p.session_type_id, st.name AS service_type,
               st.display_name, pr.effective_from::text, pr.price, pr.duration, pr.is_active
        FROM pricing_rates pr
        JOIN pricing p ON p.id = pr.pricing_id
        JOIN session_types st ON st.id = p.session_type_id
        ORDER BY pr.pricing_id, pr.effective_from DESC
    `);
    const rules = await client.query(
        'SELECT duration, effective_from::text, pricing_id FROM pricing_assignment_rules'
    );
    return { rates: rates.rows, rules: rules.rows };
};

const normalizeService = value => String(value || '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[_-]+/g, ' ');

const aliases = {
    individual: ['individual', 'terapia individual'],
    couple: ['couple', 'pareja', 'parejas', 'terapia de pareja', 'terapia de parejas'],
    family: ['family', 'familia', 'familiar', 'terapia familiar'],
    group: ['group', 'grupo', 'grupal', 'terapia grupal'],
    emdr: ['emdr', 'terapia emdr']
};

const cleanTitle = event => (event.summary || '').replace(/\/[^/]+\//g, '').trim();

const getServiceLabel = event => {
    const properties = event.extendedProperties || {};
    const metadata = properties.private?.session_type || properties.shared?.session_type;
    return normalizeService(metadata || cleanTitle(event).match(/\[servicio:\s*([^\]]+)\]/i)?.[1]);
};

const getEventServiceType = (event, rates) => {
    const title = cleanTitle(event);
    const label = getServiceLabel(event);
    const services = new Map(rates.map(rate => [rate.service_type, rate.display_name]));
    if (label) {
        const match = [...services].find(([slug, name]) => [normalizeService(slug), normalizeService(name), ...(aliases[slug] || [])].includes(label));
        return match?.[0] ?? null;
    }

    // A standalone label or an explicit heading describes the service.
    // Free text can contain surnames or notes that match service names.
    const heading = normalizeService(title.split(/\s*[:–—]\s*|\s+-\s+/)[0]);
    const matches = [...services].filter(([slug, name]) => [normalizeService(slug), normalizeService(name), ...(aliases[slug] || [])].includes(heading));
    return matches.length === 1 ? matches[0][0] : null;
};

// Version of every catalog entry in force on a given civil date.
const ratesOn = (rates, date) => {
    const effectiveDate = getMadridDate(date);
    const current = new Map();
    for (const rate of rates) {
        if (rate.effective_from > effectiveDate) continue;
        const previous = current.get(rate.pricing_id);
        if (!previous || previous.effective_from < rate.effective_from) current.set(rate.pricing_id, rate);
    }
    return current;
};

const asTariff = rate => rate ? { ...rate, price: Number(rate.price) } : null;

const resolveTariff = (rates, serviceType, durationMinutes, date) => {
    if (!serviceType) return null;
    const matches = [...ratesOn(rates, date).values()].filter(rate =>
        rate.service_type === serviceType && rate.is_active && rate.duration === durationMinutes);
    return matches.length === 1 ? asTariff(matches[0]) : null;
};

const resolveRuleTariff = ({ rates, rules }, durationMinutes, date) => {
    const effectiveDate = getMadridDate(date);
    const rule = rules
        .filter(item => item.duration === durationMinutes && item.effective_from <= effectiveDate)
        .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
    if (!rule?.pricing_id) return null;
    const rate = ratesOn(rates, date).get(rule.pricing_id);
    return rate?.is_active && rate.duration === durationMinutes ? asTariff(rate) : null;
};

// An event that names its service is priced by that service. Otherwise the
// assignment rules configured in administration decide. No amount lives in code.
const priceSession = (catalog, event, durationMinutes, date) => {
    const serviceType = getEventServiceType(event, catalog.rates);
    const tariff = serviceType || getServiceLabel(event)
        ? resolveTariff(catalog.rates, serviceType, durationMinutes, date)
        : resolveRuleTariff(catalog, durationMinutes, date);
    return { serviceType, tariff };
};

module.exports = {
    MADRID_TIME_ZONE, isCalendarDate, getMadridDateTime, getMadridDate, getMadridDayStart,
    getTariffCatalog, getEventServiceType, resolveTariff, priceSession
};
