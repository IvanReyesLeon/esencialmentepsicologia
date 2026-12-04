import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PricingTab from './PricingTab';
import { pricingAPI } from '../services/api';

jest.mock('../services/api', () => ({
    pricingAPI: {
        update: jest.fn(), create: jest.fn(), delete: jest.fn(),
        getRules: jest.fn(), saveRule: jest.fn(), getHistory: jest.fn()
    }
}));
jest.mock('./Toast', () => ({ message }) => <p role="status">{message}</p>);

const individual = {
    id: 1, session_type_id: 1, session_type_name: 'individual', session_type_display_name: 'Individual',
    name: 'Individual', price: '60.00', duration: 60, is_active: true, is_public: true, effective_from: '2026-01-01'
};
const internal = {
    id: 7, session_type_id: 7, session_type_name: 'unlabelled', session_type_display_name: 'Sin servicio identificado',
    name: 'Respaldo 90', price: '80.00', duration: 90, is_active: true, is_public: false, effective_from: '2026-01-01'
};

beforeEach(() => {
    pricingAPI.getRules.mockResolvedValue({
        data: [{ duration: 90, effective_from: '0001-01-01', pricing_id: 7, pricing_name: 'Respaldo 90',
            price: '80.00', tariff_duration: 90, is_active: true, in_force: true }]
    });
    pricingAPI.getHistory.mockResolvedValue({ data: [] });
});

afterEach(() => jest.clearAllMocks());

test('a retroactive change shows its impact and is confirmed with the reviewed token', async () => {
    pricingAPI.update
        .mockRejectedValueOnce({ response: { status: 409, data: { impact: {
            token: 'reviewed', from: '2026-01-01', until: '2027-01-01', changedCount: 1, difference: 2,
            protectedCount: 3, invoicedCount: 4, unresolvedCount: 0,
            changed: [{ id: 'a', date: '2026-01-02', startTime: '12:00', therapistName: 'Colaboración',
                durationMinutes: 60, oldPrice: 60, newPrice: 62 }]
        } } } })
        .mockResolvedValueOnce({ data: {} });
    const onRefresh = jest.fn().mockResolvedValue();
    render(<PricingTab pricing={[individual, internal]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: 'Editar tarifa Individual' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Precio (€)' }), { target: { value: '62' } });
    fireEvent.change(screen.getByLabelText('Entrada en vigor'), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: /guardar$/i }));

    const dialog = await screen.findByRole('dialog', { name: /impacto del cambio retroactivo/i });
    expect(within(dialog).getByText(/facturas emitidas que se conservan: 4/i)).toBeInTheDocument();
    expect(onRefresh).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /confirmar cambio retroactivo/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(pricingAPI.update).toHaveBeenLastCalledWith(1, expect.objectContaining({ price: '62', impact_token: 'reviewed' }));
    expect(onRefresh).toHaveBeenCalled();
});

test('the entry date defaults to today and assignment rules are edited from the panel', async () => {
    pricingAPI.saveRule.mockResolvedValue({ data: {} });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
    render(<PricingTab pricing={[individual, internal]} onRefresh={jest.fn().mockResolvedValue()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Editar tarifa Respaldo 90' }));
    expect(screen.getByLabelText('Entrada en vigor')).toHaveValue(today);

    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar regla de 90 minutos' }));
    expect(screen.getByLabelText('Vigencia de la regla')).toHaveValue(today);
    fireEvent.change(screen.getByLabelText('Tarifa asignada'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar regla' }));

    await waitFor(() => expect(pricingAPI.saveRule).toHaveBeenCalledWith({ duration: 90, pricing_id: null, effective_from: today }));
});
