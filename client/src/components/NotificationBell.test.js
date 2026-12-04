import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import NotificationBell from './NotificationBell';
import PercentageNotice from './PercentageNotice';
import { notificationsAPI } from '../services/api';

jest.mock('../services/api', () => ({
    notificationsAPI: { getAll: jest.fn(), markAsRead: jest.fn(), markAllAsRead: jest.fn() }
}));

const warning = {
    id: 7, type: 'warning', is_read: false, created_at: '2026-12-03T10:00:00Z',
    message: 'Cambio de porcentaje en la factura', invoice_id: 31, invoice_month: 10, invoice_year: 2026
};

test('a percentage warning links to the review of its invoice', async () => {
    notificationsAPI.getAll.mockResolvedValue({ data: [warning] });
    notificationsAPI.markAsRead.mockResolvedValue({});
    const onOpenInvoice = jest.fn();
    render(<NotificationBell onOpenInvoice={onOpenInvoice} />);

    fireEvent.click(await screen.findByText('1'));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar factura' }));

    expect(onOpenInvoice).toHaveBeenCalledWith({ id: 31, month: 10, year: 2026 });
    await waitFor(() => expect(notificationsAPI.markAsRead).toHaveBeenCalledTimes(1));
});

test('the invoice warning states both percentages and what the centre gains or loses', () => {
    render(<PercentageNotice
        therapistName="Colaboración Sintética"
        period="Noviembre 2026"
        notice={{
            usualTherapistPercentage: '60.00', usualSource: 'initial', newTherapistPercentage: '65.00',
            usualCenterAmount: '22.00', newCenterAmount: '19.25', centerDifference: '-2.75'
        }}
    />);

    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Colaboración Sintética, Noviembre 2026');
    expect(note).toHaveTextContent('Referencia inicial: 60 % terapeuta → nuevo: 65 % terapeuta');
    expect(note).toHaveTextContent(/2,75\s€ menos: 19,25\s€ en lugar de 22,00\s€/);
});
