import React from 'react';
import { readFileSync } from 'fs';
import path from 'path';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import OnlineTherapy from './OnlineTherapy';
import { pricingAPI } from '../services/api';

const tariffPage = require('../../api/tariff-page');
// jsdom lacks it; the function runs on Node.
if (!AbortSignal.timeout) AbortSignal.timeout = () => new AbortController().signal;

jest.mock('../services/api', () => ({ pricingAPI: { getAll: jest.fn() } }));

const catalog = [
    { id: 1, name: 'Individual', session_type_name: 'individual', duration: 60, price: '60.00', description: 'Sesión <individual>', is_active: true },
    { id: 2, name: 'Pareja (60 min)', session_type_name: 'couple', duration: 60, price: '70.00', description: '', is_active: true },
    { id: 5, name: 'Pareja (90 min)', session_type_name: 'couple', duration: 90, price: '92.50', description: 'Hora y media', is_active: true },
    { id: 6, name: 'EMDR', session_type_name: 'emdr', duration: 75, price: '70.00', description: '', is_active: true }
];

const page = () => <HelmetProvider><MemoryRouter><OnlineTherapy /></MemoryRouter></HelmetProvider>;
const cards = container => [...container.querySelectorAll('.online-price-card')]
    .map(card => card.textContent.replace(/\s+/g, ''));

async function serve(name, fetcher, template) {
    const fs = require('fs');
    const os = require('os');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tariff-'));
    fs.writeFileSync(path.join(directory, name === 'llms-full' ? 'llms-full.txt' : 'terapia-online.html'), template);
    const headers = {};
    let body;
    await tariffPage.createHandler({ fetcher, templates: directory })(
        { url: `/api/tariff-page?page=${name}` },
        { setHeader: (key, value) => { headers[key] = value; }, end: value => { body = value; } }
    );
    fs.rmSync(directory, { recursive: true, force: true });
    return { headers, body };
}

const answer = items => async () => ({ ok: true, json: async () => items });

// The template is what the prerender produces: the page without tariffs.
async function template() {
    pricingAPI.getAll.mockRejectedValue(new Error('blocked during prerender'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const view = render(page());
    await screen.findByText('Consulta las tarifas vigentes con nuestro equipo.');
    const slot = view.container.querySelector('[data-tariff-slot]').outerHTML;
    view.unmount();
    const graph = { '@graph': [{ '@type': 'Service', name: 'Terapia online' }] };
    return `<html><head><script data-rh="true" type="application/ld+json">${JSON.stringify(graph)}</script></head><body>${slot}</body></html>`;
}

test('the server rendered HTML shows the same cards and price as the application', async () => {
    const html = await template();
    expect(html).not.toMatch(/€|"offers"/);
    const served = await serve('terapia-online', answer(catalog), html);

    const parsed = new DOMParser().parseFromString(served.body, 'text/html');
    pricingAPI.getAll.mockResolvedValue({ data: catalog });
    const view = render(page());
    await waitFor(() => expect(cards(view.container)).toHaveLength(3));

    expect(cards(parsed)).toEqual(cards(view.container));
    const data = JSON.parse(parsed.querySelector('script[type="application/ld+json"]').textContent);
    expect(data['@graph'][0].offers).toMatchObject({ price: '60.00', priceCurrency: 'EUR' });
    expect(served.headers['Cache-Control']).toContain('s-maxage=300');
});

test('a new tariff reaches the served HTML without building again', async () => {
    const html = await template();
    const changed = catalog.map(item => (item.id === 1 ? { ...item, price: '65.00' } : item));
    const served = await serve('terapia-online', answer(changed), html);
    expect(served.body).toContain('<span class="amount">65</span>');
    expect(served.body).toContain('"price":"65.00"');
});

test('answer engines get the current list and no price at all if the catalog fails', async () => {
    const source = readFileSync(path.join(__dirname, '../../public/llms-full.txt'), 'utf8');
    const served = await serve('llms-full', answer(catalog), source);
    expect(served.body).toContain('Individual (60 min), 60 €');
    expect(served.body).toContain('Pareja (90 min), 92,5 €');

    jest.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await serve('llms-full', async () => { throw new Error('asleep'); }, source);
    expect(failed.body).toBe(source);
    expect(failed.headers['Cache-Control']).toBe('no-store');
});
