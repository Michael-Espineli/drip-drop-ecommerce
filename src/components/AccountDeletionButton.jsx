import { useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { appAlert, appConfirm } from '../utils/appDialog';
import { functions } from '../utils/config';
import { userFacingErrorMessage } from '../utils/permissionErrors';

export default function AccountDeletionButton({ className, disabled }) {
  const [submitting, setSubmitting] = useState(false);

  async function requestDeletion() {
    setSubmitting(true);
    try {
      const confirmed = await appConfirm({
        title: 'Request account deletion?',
        message: 'This requests permanent deletion of your Drip Drop account and associated personal data. Records that must be retained, such as certain financial records, may be kept.',
        confirmLabel: 'Request Account Deletion',
        variant: 'danger',
      });
      if (!confirmed) return;

      const requestAccountDeletion = httpsCallable(functions, 'requestAccountDeletion');
      const { data } = await requestAccountDeletion({ confirm: true });
      if (typeof data?.requestId !== 'string' || !data.requestId || !Number.isInteger(data.reviewDays) || data.reviewDays <= 0) {
        throw new Error('We could not confirm your request. Please try again.');
      }
      await appAlert({
        title: 'Deletion requested',
        message: `We’ll review your request within ${data.reviewDays} days and email you when deletion is complete. Reference: ${data.requestId}`,
      });
    } catch (error) {
      await appAlert({ title: 'Request could not be confirmed', message: userFacingErrorMessage(error, 'Please try again.') });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <button type="button" className={className} disabled={disabled || submitting} onClick={requestDeletion}>
      {submitting ? 'Requesting deletion…' : 'Delete Account'}
    </button>
  );
}
