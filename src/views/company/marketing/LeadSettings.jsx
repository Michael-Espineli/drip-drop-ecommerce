import React, { useContext, useState } from 'react';
import { getFirestore, serverTimestamp, setDoc } from 'firebase/firestore';
import { ClipboardDocumentListIcon } from '@heroicons/react/24/outline';
import { useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { Context } from '../../../context/AuthContext';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import useLeadIntakeQuestions from '../../../hooks/useLeadIntakeQuestions';
import { leadIntakeSettingsRef, normalizeIntakeQuestions } from '../../../utils/leads/leadIntake';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

function LeadIntakeSettingsForm({ db, companyId, questions }) {
    const { can, requirePermission } = useCompanyPermissions();
    const [saved, setSaved] = useState(questions.join('\n'));
    const [draft, setDraft] = useState(saved);
    const [saving, setSaving] = useState(false);
    const nextQuestions = normalizeIntakeQuestions(draft.split('\n'));
    const nextText = nextQuestions.join('\n');

    const save = async (event) => {
        event.preventDefault();
        if (saving || nextText === saved || !requirePermission('900', 'update lead settings')) return;

        setSaving(true);
        try {
            await setDoc(leadIntakeSettingsRef(db, companyId), { questions: nextQuestions, updatedAt: serverTimestamp() }, { merge: true });
            setSaved(nextText);
            setDraft(nextText);
            toast.success('Lead settings saved.');
        } catch (error) {
            toast.error(userFacingErrorMessage(error, 'Could not save lead settings.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <form onSubmit={save} className="space-y-3">
            <label htmlFor="private-note-questions" className="block text-sm font-semibold text-slate-900">Questions</label>
            <p id="private-note-question-help" className="text-sm text-slate-600">Enter one question per line. Leave the list empty to turn off the template for new leads.</p>
            <textarea
                id="private-note-questions"
                value={draft}
                aria-describedby="private-note-question-help"
                onChange={(event) => setDraft(event.target.value)}
                disabled={saving || !can('900')}
                placeholder={'What service are they looking for?\nWhen would they like to get started?'}
                rows={8}
                className="w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <button type="submit" disabled={saving || !can('900') || nextText === saved} className={workspaceButtonClass({ tone: 'blue' })}>
                {saving ? 'Saving…' : 'Save Lead Settings'}
            </button>
        </form>
    );
}

export default function LeadSettings() {
    const { recentlySelectedCompany: companyId } = useContext(Context);
    const { state } = useLocation();
    const db = getFirestore();
    const { questions, loading, error } = useLeadIntakeQuestions(db, companyId);
    const backLink = state?.fromCompanySettings
        ? { to: '/company/settings', label: 'Back to Settings' }
        : { to: '/company/leads', label: 'Back to Leads' };

    return (
        <div className="min-h-screen space-y-6 bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
            <WorkspaceHeader title="Lead Settings" backLink={backLink} />
            <section className="max-w-3xl rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <WorkspaceSectionHeader
                    icon={ClipboardDocumentListIcon}
                    title="Company Private Notes Template"
                    subtitle="This text appears in the private notes box on new leads. Staff can also insert it into an existing lead’s notes."
                />
                {error && <p role="alert" className="text-sm text-rose-700">{userFacingErrorMessage(error, 'Could not load lead settings.')}</p>}
                {!companyId && <p className="text-sm text-slate-600">Select a company to edit its lead settings.</p>}
                {companyId && loading && <p role="status" className="text-sm text-slate-600">Loading lead settings…</p>}
                {companyId && !loading && !error && <LeadIntakeSettingsForm key={companyId} db={db} companyId={companyId} questions={questions} />}
            </section>
        </div>
    );
}
