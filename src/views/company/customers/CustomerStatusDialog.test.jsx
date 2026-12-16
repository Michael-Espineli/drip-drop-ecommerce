import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CustomerStatusDialog from './CustomerStatusDialog';

function openDialog(overrides = {}) {
    const props = {
        nextActive: false,
        customerName: 'Sam Pool',
        can: () => true,
        onStep: jest.fn().mockResolvedValue({}),
        onSave: jest.fn().mockResolvedValue(undefined),
        onClose: jest.fn(),
        ...overrides,
    };
    render(<CustomerStatusDialog {...props} />);
    return props;
}

test('starts with every option selected and saves only the selected changes while showing progress', async () => {
    let completeRoutes;
    const pending = new Promise(resolve => { completeRoutes = resolve; });
    const onStep = jest.fn().mockImplementationOnce(() => pending).mockResolvedValue({});
    const { onSave, onClose } = openDialog({ onStep });
    expect(screen.getAllByRole('checkbox')).toHaveLength(7);
    screen.getAllByRole('checkbox').forEach(checkbox => expect(checkbox).toBeChecked());
    fireEvent.click(screen.getByRole('checkbox', { name: /stop recurring billing/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Make Inactive' }));

    expect(screen.getByRole('status')).toHaveTextContent('End routes and service visits');
    expect(screen.getByRole('button', { name: /making inactive/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();

    completeRoutes({ routes: 1 });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onStep.mock.calls.map(([id]) => id)).toEqual(['routes', 'agreements', 'locations', 'equipment', 'repairRequests', 'pipeline']);
});

test('a failed step keeps the dialog open and retry skips work that already completed', async () => {
    const onStep = jest.fn().mockResolvedValueOnce({ routes: 2 })
        .mockRejectedValueOnce(new Error('Billing service is temporarily unavailable.')).mockResolvedValue({});
    const { onSave, onClose } = openDialog({ onStep });
    fireEvent.click(screen.getByRole('button', { name: 'Make Inactive' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Billing service is temporarily unavailable.');
    expect(screen.getByRole('checkbox', { name: /end routes and service visits/i })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onStep.mock.calls.map(([id]) => id)).toEqual(['routes', 'billing', 'billing', 'agreements', 'locations', 'equipment', 'repairRequests', 'pipeline']);
    expect(onSave.mock.calls[0][0].routes).toEqual({ routes: 2 });
});
