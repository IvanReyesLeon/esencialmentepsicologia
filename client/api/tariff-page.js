'use strict';
// Vercel function behind /terapia-online and /llms-full.txt. The build leaves a
// template without prices; this renders it with the public catalog on the server, so
// the HTML that search and answer engines read follows the administration without a
// new build. Vercel's CDN keeps the result for a few minutes.

const { readFileSync } = require('node:fs');
const path = require('node:path');

const API_URL = process.env.TARIFF_API_URL || 'https://esencialmentepsicologia.onrender.com';
const SITE_URL = 'https://www.esencialmentepsicologia.com';
// Long enough for the backend to wake up from a cold start.
const TIMEOUT_MS = 55000;
const FRESH = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';

const CARDS_SLOT = /(<div class="pricing-cards-container" data-tariff-slot="cards">)\s*<p [^>]*data-tariff-status[^>]*>[^<]*<\/p>\s*(<\/div>)/;
const LLMS_SENTENCE = 'Tarifas transparentes: las tarifas vigentes de cada tipo de sesión y duración se publican en https://www.esencialmentepsicologia.com/servicios.';
const FEATURES = [
    'Psicólogo colegiado asignado a tu caso', 'Plataforma de videollamada cifrada y segura',
    'Flexibilidad de horarios (mañanas y tardes)', 'Factura sanitaria válida para aseguradoras/reembolso'
];

const formatPrice = value => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(value);
const escapeHtml = value => String(value).replace(/[&<>"']/g,
    character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const title = item => item.name || item.session_type_display_name;

const publicRates = items => items.filter(item => item.is_active !== false && Number(item.price) > 0);

// Mirrors the cards of src/pages/OnlineTherapy.js; a test keeps both in step.
function renderCards(rates) {
    return rates.slice(0, 3).map((item, index) => `<div class="online-price-card ${index === 0 ? 'featured-card' : ''}">`
        + (index === 0 ? '<span class="featured-ribbon">Más habitual</span>' : '')
        + `<div class="card-top"><h3>${escapeHtml(title(item))}</h3>`
        + `<div class="price-tag"><span class="currency">€</span><span class="amount">${formatPrice(item.price)}</span><span class="per-session">/ sesión</span></div>`
        + `<p class="duration-tag">⏱️ ${Number(item.duration)} minutos de atención directa</p></div>`
        + `<div class="card-body">${item.description ? `<p class="card-desc">${escapeHtml(item.description)}</p>` : ''}`
        + `<ul class="price-features">${FEATURES.map(feature => `<li>✓ ${feature}</li>`).join('')}</ul></div>`
        + '<div class="card-action"><a class="btn btn-primary btn-block" href="/contacto">Reservar Consulta</a></div></div>'
    ).join('');
}

const individualRate = rates => rates.find(item => item.session_type_name === 'individual' && Number(item.duration) === 60);

function addOffer(html, rates) {
    const rate = individualRate(rates);
    if (!rate) return html;
    return html.replace(/(<script[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/g, (match, open, body, close) => {
        let data;
        try { data = JSON.parse(body); } catch { return match; }
        const service = (data['@graph'] || [data]).find(node => [].concat(node['@type']).includes('Service'));
        if (!service) return match;
        service.offers = {
            '@type': 'Offer', price: rate.price, priceCurrency: 'EUR',
            availability: 'https://schema.org/InStock', url: `${SITE_URL}/terapia-online`
        };
        return open + JSON.stringify(data).replace(/</g, '\\u003c') + close;
    });
}

const PAGES = {
    'terapia-online': {
        file: 'terapia-online.html',
        type: 'text/html; charset=utf-8',
        render: (template, rates) => addOffer(
            template.replace(CARDS_SLOT, (match, open, close) => open + renderCards(rates) + close), rates)
    },
    'llms-full': {
        file: 'llms-full.txt',
        type: 'text/plain; charset=utf-8',
        render: (template, rates) => template.replace(LLMS_SENTENCE, () => `Tarifas vigentes por sesión: ${rates
            .map(item => `${title(item)}${/\bmin\b/.test(title(item)) ? '' : ` (${Number(item.duration)} min)`}, ${formatPrice(item.price)} €`)
            .join('; ')}. Detalle en ${SITE_URL}/servicios.`)
    }
};

async function loadRates(fetcher) {
    const response = await fetcher(`${API_URL}/api/pricing`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`catalog answered ${response.status}`);
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error('catalog answered something else');
    return publicRates(items);
}

function createHandler({ fetcher = (...args) => fetch(...args), templates = path.join(__dirname, '..', 'seo-templates') } = {}) {
    return async (req, res) => {
        const page = PAGES[new URL(req.url, SITE_URL).searchParams.get('page')];
        if (!page) {
            res.statusCode = 404;
            return res.end('Not found');
        }
        const template = readFileSync(path.join(templates, page.file), 'utf8');
        res.setHeader('Content-Type', page.type);
        try {
            const rates = await loadRates(fetcher);
            res.setHeader('Cache-Control', rates.length ? FRESH : 'no-store');
            return res.end(rates.length ? page.render(template, rates) : template);
        } catch (error) {
            // Without the catalog no amount is shown: an outdated price is worse than none.
            console.error('Tariff page served without prices:', error.message);
            res.setHeader('Cache-Control', 'no-store');
            return res.end(template);
        }
    };
}

module.exports = createHandler();
Object.assign(module.exports, { CARDS_SLOT, LLMS_SENTENCE, createHandler, renderCards });
