import React, { useCallback, useEffect, useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { httpsCallable } from 'firebase/functions';
import QRCode from 'qrcode';
import toast from 'react-hot-toast';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { POOL_HISTORY_DEFAULT_DAYS, POOL_HISTORY_MAX_DAYS, poolHistoryUrl } from '../../../utils/poolHistoryShare';

const inputClass = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900';
const buttonClass = 'inline-flex min-h-9 items-center justify-center rounded-md border px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';
const primaryButton = `${buttonClass} border-blue-600 bg-blue-600 text-white hover:bg-blue-700`;
const secondaryButton = `${buttonClass} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
const dangerButton = `${buttonClass} border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100`;

export default function PoolHistoryShareDialog({ companyId, customerId, serviceLocationId, bodyOfWaterId, bodyName, onClose }) {
    const [settings, setSettings] = useState(null);
    const [days, setDays] = useState(POOL_HISTORY_DEFAULT_DAYS);
    const [label, setLabel] = useState('Pool');
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const [confirmDisable, setConfirmDisable] = useState(false);
    const [preview, setPreview] = useState(null);
    const token = settings?.token;
    const url = token && settings.available ? poolHistoryUrl(token) : '';
    const hasEdits = label.trim() !== settings?.label || Number(days) !== settings?.days;

    const requestShare = useCallback(async (action, values = {}) => {
        const { data } = await httpsCallable(functions, 'managePoolHistoryShare')({
            action, companyId, customerId, serviceLocationId, bodyOfWaterId, ...values,
        });
        return data;
    }, [bodyOfWaterId, companyId, customerId, serviceLocationId]);

    useEffect(() => {
        let cancelled = false;
        setError('');
        setBusy('load');
        requestShare('get').then((data) => {
            if (cancelled) return;
            setSettings(data);
            setLabel(data.label);
            setDays(data.days);
        }).catch((failure) => {
            if (!cancelled) setError(userFacingErrorMessage(failure, 'Could not load pool sharing settings.'));
        }).finally(() => {
            if (!cancelled) setBusy('');
        });
        return () => { cancelled = true; };
    }, [requestShare, retry]);

    useEffect(() => {
        let cancelled = false;
        if (url) {
            QRCode.toDataURL(url, { width: 256, margin: 4, errorCorrectionLevel: 'M' })
                .then((image) => { if (!cancelled) setPreview({ url, image }); })
                .catch(() => { if (!cancelled) setPreview(null); });
        }
        return () => { cancelled = true; };
    }, [url]);

    const changeSharing = async (action, values) => {
        setBusy(action);
        setError('');
        try {
            const data = await requestShare(action, values);
            setSettings(data);
            setLabel(data.label);
            setDays(data.days);
            setConfirmDisable(false);
            toast.success(action === 'disable' ? 'Public pool history disabled.' : 'Public pool history saved.');
        } catch (failure) {
            const fallback = action === 'disable' ? 'Could not disable public sharing.' : 'Could not save public sharing.';
            setError(userFacingErrorMessage(failure, fallback));
        } finally {
            setBusy('');
        }
    };

    const save = (event) => {
        event.preventDefault();
        if (busy || confirmDisable || !settings?.available) return;
        changeSharing('save', { days: Number(days), label, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    };

    const downloadPdf = async () => {
        setBusy('download');
        setError('');
        try {
            const { createPoolHistoryPdf } = await import('../../../utils/poolHistoryPdf');
            const pdf = await createPoolHistoryPdf({ url, label: settings.label });
            const slug = settings.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            await pdf.save(`${slug || 'pool'}-history-qr.pdf`, { returnPromise: true });
        } catch {
            setError('Could not download the QR code PDF. Try again.');
        } finally {
            setBusy('');
        }
    };

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(url);
            toast.success('Public link copied.');
        } catch {
            setError('Could not copy automatically. Select and copy the public link below.');
        }
    };

    const mayClose = !busy || busy === 'load';
    return (
        <Dialog open onClose={() => { if (mayClose) onClose(); }} className="relative z-[60]">
            <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
            <div className="fixed inset-0 overflow-y-auto p-3 sm:p-6">
                <div className="flex min-h-full items-center justify-center">
                    <DialogPanel className="w-full max-w-lg rounded-xl bg-white shadow-xl">
                        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
                            <div className="min-w-0">
                                <DialogTitle className="text-lg font-bold text-slate-950">Public Pool History</DialogTitle>
                                <p className="mt-1 break-words text-sm text-slate-500">{bodyName}</p>
                            </div>
                            <button type="button" onClick={onClose} disabled={!mayClose} aria-label="Close public pool history" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-50">
                                <XMarkIcon className="h-5 w-5" />
                            </button>
                        </div>
                        <div className="space-y-4 px-5 py-4">
                            {error && <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
                            {busy === 'load' && <p role="status" className="text-sm text-slate-600">Loading sharing settings…</p>}
                            {!settings && !busy && (
                                <button type="button" className={secondaryButton} onClick={() => setRetry((value) => value + 1)}>
                                    Try Again
                                </button>
                            )}
                            {settings && (
                                <>
                                    <p className="text-sm text-slate-600">
                                        {settings.available
                                            ? 'Anyone with the link can see this pool’s recorded water readings and chemical dosages.'
                                            : 'Public history is unavailable while this pool, location, or customer is inactive.'}
                                    </p>
                                    {settings.available && (
                                        <form onSubmit={save}>
                                            <fieldset disabled={Boolean(busy) || confirmDisable} className="space-y-3">
                                                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
                                                    <label className="text-sm font-semibold text-slate-700">
                                                        Public pool name
                                                        <input className={inputClass} value={label} maxLength={80} required onChange={(event) => setLabel(event.target.value)} />
                                                    </label>
                                                    <label className="text-sm font-semibold text-slate-700">
                                                        History days
                                                        <input className={inputClass} type="number" value={days} min={1} max={POOL_HISTORY_MAX_DAYS} required onChange={(event) => setDays(event.target.value)} />
                                                    </label>
                                                </div>
                                                <button type="submit" disabled={Boolean(token) && !hasEdits} className={token ? secondaryButton : primaryButton}>
                                                    {busy === 'save' ? 'Saving…' : token ? 'Save Changes' : 'Enable Public History'}
                                                </button>
                                            </fieldset>
                                        </form>
                                    )}
                                    {url && (
                                        <div className="space-y-3 border-t border-slate-200 pt-4">
                                            {preview?.url === url && (
                                                <img src={preview.image} width="160" height="160" alt="QR code for this pool’s public service history" className="mx-auto rounded-lg border border-slate-200 bg-white" />
                                            )}
                                            <label className="block text-sm font-semibold text-slate-700">
                                                Public link
                                                <input className={inputClass} value={url} readOnly onFocus={(event) => event.target.select()} />
                                            </label>
                                            <div className="flex flex-wrap gap-2">
                                                <button type="button" onClick={downloadPdf} disabled={Boolean(busy) || confirmDisable} className={primaryButton}>
                                                    {busy === 'download' ? 'Preparing PDF…' : 'Download QR PDF'}
                                                </button>
                                                <button type="button" onClick={copyLink} disabled={Boolean(busy) || confirmDisable} className={secondaryButton}>Copy Link</button>
                                                <a href={url} target="_blank" rel="noreferrer" className={secondaryButton}>Open Public Page</a>
                                            </div>
                                        </div>
                                    )}
                                    {token && (confirmDisable ? (
                                        <div className="space-y-2 rounded-md border border-rose-200 bg-rose-50 p-3">
                                            <p className="text-sm text-slate-800">Disabling sharing deactivates this link and any printed copies of this QR code.</p>
                                            <div className="flex flex-wrap gap-2">
                                                <button type="button" onClick={() => changeSharing('disable')} disabled={Boolean(busy)} className={dangerButton}>
                                                    {busy === 'disable' ? 'Disabling…' : 'Disable Sharing'}
                                                </button>
                                                <button type="button" onClick={() => setConfirmDisable(false)} disabled={Boolean(busy)} className={secondaryButton}>Cancel</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <button type="button" onClick={() => setConfirmDisable(true)} disabled={Boolean(busy)} className={dangerButton}>
                                            Disable Public History
                                        </button>
                                    ))}
                                </>
                            )}
                        </div>
                    </DialogPanel>
                </div>
            </div>
        </Dialog>
    );
}
