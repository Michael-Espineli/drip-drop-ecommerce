import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AppDialogProvider from './AppDialogProvider';
import { saveWithCurrentWeekReview } from './CurrentWeekRouteReview';

const preview = {
  reviewRequired: true, previewId: 'review', today: '2026-11-05', weekStart: '2026-11-01', weekEnd: '2026-11-07', effectiveDate: '2026-11-08',
  technicians: [{ id: 'other', name: 'Technician B' }, { id: 'tech', name: 'Technician B' }],
  schedules: [{ id: 'rss', customer: 'Pool customer', nextDay: 'Monday', nextTech: 'Technician B',
    nextDates: ['2026-11-09'], visits: [{ id: 'stop', dateKey: '2026-11-06', state: 'open', status: 'Not Finished', technician: 'Technician A' }] }],
};
const recurringAssignment = { recurringServiceStop: { techId: 'tech' } };

async function openReview(callable, assignment = recurringAssignment) {
  render(<AppDialogProvider><span>Route</span></AppDialogProvider>);
  let result;
  await act(async () => { result = saveWithCurrentWeekReview(callable, { companyId: 'company', ...assignment }); });
  return { result };
}

test('Cancel keeps the form open and makes only a read-only preview request', async () => {
  const callable = jest.fn().mockResolvedValue({ data: preview });
  const { result } = await openReview(callable);
  expect(screen.getByRole('button', { name: 'Save change' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'Keep as scheduled' })).not.toBeChecked();
  expect(screen.getByRole('radio', { name: 'Move this week' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await result).toBeNull();
  expect(callable).toHaveBeenCalledTimes(1);
  expect(callable).toHaveBeenCalledWith({ companyId: 'company', ...recurringAssignment, currentWeekReview: { action: 'preview' } });
});

test('a planned route transfer with the same schedule shows the existing visit without asking to reschedule it', async () => {
  const schedule = {
    ...preview.schedules[0], routeMembershipOnly: true, nextDates: [],
    visits: [{ ...preview.schedules[0].visits[0], state: 'routeMembershipOnly' }],
  };
  const callable = jest.fn()
    .mockResolvedValueOnce({ data: { ...preview, schedules: [schedule] } })
    .mockResolvedValueOnce({ data: { success: true, destinationRouteId: 'destination' } });
  const { result } = await openReview(callable);

  expect(screen.getByRole('heading', { name: 'Review route moves' })).toBeInTheDocument();
  expect(screen.getByText(/Technician A/)).toBeInTheDocument();
  expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
  expect(await result).toEqual({ success: true, destinationRouteId: 'destination' });
  expect(callable.mock.calls[1][0].currentWeekReview.choices).toEqual([]);
});

test.each([
  ['Thursday', '2026-11-05', recurringAssignment],
  ['Saturday', '2026-11-07', { newTech: { userId: 'tech' } }],
  ['Friday', '2026-11-06', { targetTech: { userId: 'tech' } }],
])('a move to %s defaults to this week’s date and the new technician', async (nextDay, dateKey, assignment) => {
  const schedule = { ...preview.schedules[0], nextDay };
  const callable = jest.fn().mockResolvedValueOnce({ data: { ...preview, schedules: [schedule] } })
    .mockResolvedValueOnce({ data: { success: true } });
  const { result } = await openReview(callable, assignment);
  fireEvent.click(screen.getByRole('radio', { name: 'Move this week' }));
  expect(screen.getByLabelText('New visit date')).toHaveValue(dateKey);
  expect(screen.getByLabelText('Technician for this visit')).toHaveValue('tech');
  expect(callable).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await result).toEqual({ success: true });
  expect(callable.mock.calls[1][0].currentWeekReview.choices).toEqual([
    { stopId: 'stop', action: 'move', dateKey, techId: 'tech' },
  ]);
});

test('a past recurring weekday needs a date and a failed confirmation can retry with the same request ID', async () => {
  const callable = jest.fn().mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ data: { success: true } });
  const { result } = await openReview(callable);
  fireEvent.click(screen.getByRole('radio', { name: 'Move this week' }));
  expect(screen.getByLabelText('New visit date')).toHaveValue('');
  expect(screen.getByLabelText('Technician for this visit')).toHaveValue('tech');
  expect(screen.getByRole('button', { name: 'Save change' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('New visit date'), { target: { value: '2026-11-07' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await result).toEqual({ success: true });
  const review = callable.mock.calls[1][0].currentWeekReview;
  expect(review).toMatchObject({ action: 'commit', previewId: 'review',
    choices: [{ stopId: 'stop', action: 'move', dateKey: '2026-11-07', techId: 'tech' }] });
  expect(callable.mock.calls[2][0].currentWeekReview).toEqual(review);
});

test('manual date and technician choices survive switching between Keep and Move', async () => {
  const schedule = { ...preview.schedules[0], nextDay: 'Friday' };
  const callable = jest.fn().mockResolvedValue({ data: { ...preview, schedules: [schedule] } });
  const { result } = await openReview(callable);
  fireEvent.click(screen.getByRole('radio', { name: 'Move this week' }));
  fireEvent.change(screen.getByLabelText('New visit date'), { target: { value: '2026-11-07' } });
  fireEvent.change(screen.getByLabelText('Technician for this visit'), { target: { value: 'other' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Keep as scheduled' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Move this week' }));
  expect(screen.getByLabelText('New visit date')).toHaveValue('2026-11-07');
  expect(screen.getByLabelText('Technician for this visit')).toHaveValue('other');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await result).toBeNull();
});
