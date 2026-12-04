import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BillingTab from './BillingTab';
import { generateInvoicePDF } from '../utils/invoicePdfGenerator';

jest.mock('../services/api', () => ({ API_ROOT: 'http://localhost:3001' }));
jest.mock('../utils/invoicePdfGenerator', () => ({
    generateInvoicePDF: jest.fn(),
    isImmutableInvoiceSnapshot: (snapshot) => [1, 2].includes(snapshot?.version) &&
        Array.isArray(snapshot.sessions) && Boolean(snapshot.financial)
}));

const user = { role: 'therapist', therapist_id: 1 };
const apiResult = (data) => Promise.resolve({ ok: true, json: async () => data });
const getSubtotal = () => within(screen.getByText('SUBTOTAL:').parentElement);

async function openInvoice() {
    fireEvent.click(screen.getByRole('button', { name: /gestión de pagos/i }));
    fireEvent.click(await screen.findByRole('button', { name: /generar factura/i }));
}

afterEach(() => {
    delete global.fetch;
    jest.clearAllMocks();
});

test('previews, saves and reloads a paid session price, then restores its tariff', async () => {
    let modifiedPrice = null;
    const paidSession = {
        id: 'paid-1', title: 'Sesión de prueba', date: '2026-12-01', startTime: '16:00',
        originalPrice: 60, tariffPrice: 60, paymentStatus: 'cash', paidAmount: 60, canEditPrice: true
    };
    const session = () => ({ ...paidSession, price: modifiedPrice ?? 60, modifiedPrice });

    global.fetch = jest.fn((url, options) => {
        if (url.includes('/invoice-status?')) return apiResult({ submitted: false });
        if (url.includes('/monthly-sessions?')) return apiResult({ sessions: [session()] });
        if (url.includes('/my-data?')) return apiResult({ percentage: 60 });
        if (url.includes('/sessions/paid-1/price')) {
            const body = JSON.parse(options.body);
            expect(body).toEqual(modifiedPrice == null ? { modifiedPrice: 65.25 } : { resetToOriginal: true });
            modifiedPrice = body.resetToOriginal ? null : body.modifiedPrice;
            return apiResult(session());
        }
        if (url.includes('/global?')) return apiResult({ sessions: [] });
        throw new Error(`Unexpected request ${url}`);
    });

    const view = render(<BillingTab user={user} />);
    await openInvoice();
    fireEvent.click(await screen.findByRole('button', { name: /editar precio/i }));
    fireEvent.change(screen.getByRole('spinbutton', { name: /nuevo precio/i }), { target: { value: '65.25' } });
    expect(getSubtotal().getByText(/65,25/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/original 60,00/i)).toBeInTheDocument();

    view.unmount();
    render(<BillingTab user={user} />);
    await openInvoice();
    fireEvent.click(await screen.findByRole('button', { name: /restablecer tarifa/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /editar precio/i })).toBeEnabled());
    expect(getSubtotal().getByText(/60,00/)).toBeInTheDocument();
    expect(screen.queryByText(/original 60,00/i)).toBeNull();
});

test('renders a presented invoice from its immutable snapshot and sends it directly to the PDF', async () => {
    const snapshot = {
        version: 2,
        sessions: [{ id: 'paid-1', date: '2026-12-01', price: 65.25, originalPrice: 60, modifiedPrice: 65.25 }],
        financial: { subtotal: 65.25, centerPercentage: 40, centerAmount: 26.10, baseDisponible: 39.15, irpfAmount: 5.87, vatAmount: 0, totalAmount: 33.28 }
    };
    global.fetch = jest.fn((url) => {
        if (url.includes('/global?')) return apiResult({ sessions: [] });
        if (url.includes('/invoice-status?')) return apiResult({
            submitted: true,
            submission: { invoice_snapshot: snapshot, center_percentage: 40, irpf_percentage: 15, vat_treatment: 'EXEMPT' }
        });
        throw new Error(`Unexpected request ${url}`);
    });

    render(<BillingTab user={user} />);
    await openInvoice();
    await screen.findByRole('heading', { name: 'Factura presentada' });
    expect(screen.queryByRole('button', { name: /editar precio|restablecer tarifa/i })).toBeNull();
    expect(getSubtotal().getByText(/65,25/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /descargar pdf/i }));
    expect(generateInvoicePDF).toHaveBeenCalledWith(expect.objectContaining({ snapshot }));
    expect(global.fetch).toHaveBeenCalledTimes(2);
});

test('administration sees sessions pending review without adding them to the totals', async () => {
    global.fetch = jest.fn((url) => apiResult(url.includes('/global?') ? {
        sessions: [{ id: 'long', title: 'Sesión larga', date: '2026-12-10', startTime: '10:00', therapistName: 'Colaboración', price: null, paymentStatus: 'pending' }],
        unassigned: [{ id: 'orphan', title: 'Sesión sin etiqueta', date: '2026-12-11', startTime: '11:00', durationMinutes: 60 }]
    } : {}));

    render(<BillingTab user={{ role: 'admin' }} />);
    fireEvent.click(screen.getByRole('button', { name: /gestión de pagos/i }));
    expect(await screen.findByRole('heading', { name: 'Pendiente de revisión' })).toBeInTheDocument();
    expect(screen.getByText(/sin tarifa resuelta: 1/i)).toBeInTheDocument();
    expect(screen.getByText(/sin colaborador identificado: 1/i)).toBeInTheDocument();
    expect(screen.getByText(/Sesión sin etiqueta/)).toBeInTheDocument();
});
