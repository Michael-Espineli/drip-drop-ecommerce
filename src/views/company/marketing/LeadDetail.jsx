import LeadActionsMenu from './LeadActionsMenu';
import LeadCustomerLink from './LeadCustomerLink';
import LeadFollowUp from './LeadFollowUp';
import WorkspaceRecordHeader from '../../../components/workspace/WorkspaceRecordHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { displayRecordReference } from '../../../utils/displayReferences';
import {
    CREATE_SERVICE_AGREEMENTS_PERMISSION_ID,
    FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
    SERVICE_AGREEMENTS_PERMISSION_ID,
} from '../../../utils/companyPermissions';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useState, useEffect, useContext } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    getFirestore,
    doc,
    getDoc,
    updateDoc,
    collection,
    setDoc,
    serverTimestamp,
    query,
    where,
    getDocs
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import toast from 'react-hot-toast';
import { ClipLoader } from 'react-spinners';
import { format } from 'date-fns';
import {
    FaBriefcase,
    FaCalendarAlt,
    FaCheckCircle,
    FaEnvelope,
    FaExternalLinkAlt,
    FaFileSignature,
} from 'react-icons/fa';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import useLeadIntakeQuestions from '../../../hooks/useLeadIntakeQuestions';
import { privateNotesWriteFields, readPrivateNotes } from '../../../utils/leads/leadIntake';
import { SERVICE_STOP_TYPE_USE_CASES } from '../../../utils/serviceStopTypes/serviceStopTypeResolver';
import {
    DEFAULT_LEAD_SOURCES,
    LEAD_STAGE_OPTIONS,
    leadSourceId,
    normalizeLeadSourceItem,
    pipelineLeadSourcesRef,
} from '../../../utils/customerPipeline';
import LeadCancellationDialog from './LeadCancellationDialog';
import LeadPrivateNotesField from './LeadPrivateNotesField';
import {
    cancelLeadWithOptions,
    normalizeLeadCancellationKey,
    previewLeadCancellationTargets,
} from '../../../utils/leads/leadCancellation';
import { functions } from '../../../utils/config';
import { getCallableAuthPayload } from '../../../utils/callableAuth';
import { SalesAgreementStatus, salesCollectionNames } from '../../../utils/models/Sales';
import ServiceAgreementSendDialog from '../sales/components/ServiceAgreementSendDialog';
import { appConfirm } from '../../../utils/appDialog';

const SERVICE_STOP_OPERATION_STATUS = {
    finished: 'Finished',
    notFinished: 'Not Finished',
    skipped: 'Skipped',
};

const SERVICE_ESTIMATE_VISIT_LABEL = 'Service Estimate';
const panelClass = 'min-w-0 rounded-lg border border-slate-200 bg-white p-5 shadow-sm';
const leadStageButtonClasses = {
    Pending: 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100',
    'In Progress': 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100',
    Completed: 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
    Cancelled: 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100',
};

const terminalAgreementStatusKeys = new Set(['canceled', 'cancelled', 'rejected', 'expired', 'superseded']);

const normalizeAgreementStatusKey = (value = '') => (
    String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
);

const labelize = (value = '') => (
    String(value || 'Unknown')
        .replace(/([A-Z])/g, ' $1')
        .replace(/[_-]/g, ' ')
        .trim()
        .replace(/\b\w/g, (char) => char.toUpperCase())
);

const formatCurrency = (amountCents = 0) => (
    new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
        .format((Number(amountCents) || 0) / 100)
);

const dateFromValue = (value) => {
    if (!value) return null;
    const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const formatDateValue = (value, pattern = 'PPP', fallback = 'N/A') => {
    const date = dateFromValue(value);
    return date ? format(date, pattern) : fallback;
};

const dateValueMillis = (value) => dateFromValue(value)?.getTime() || 0;

const formatAgreementDate = (value) => formatDateValue(value, 'MMM d, yyyy', '');

const formatServiceAddress = (address = {}) => {
    if (!address) return '';
    if (typeof address === 'string') return address;

    const lineOne = [
        address.streetAddress || address.address || address.line1 || '',
        address.unit || address.address2 || '',
    ].filter(Boolean).join(' ');
    const cityState = [address.city || '', address.state || ''].filter(Boolean).join(', ');
    const postal = address.zip || address.zipCode || address.postalCode || '';
    const lineTwo = [cityState, postal].filter(Boolean).join(' ');

    return [lineOne, lineTwo].filter(Boolean).join('\n');
};

const compactText = (...values) => values
    .map((value) => String(value || '').trim())
    .find(Boolean) || '';

const leadJobIds = (lead = {}) => {
    const ids = [
        lead.latestJobId,
        lead.convertedToJobId,
        lead.jobId,
        ...(Array.isArray(lead.jobIds) ? lead.jobIds : []),
    ];

    return Array.from(new Set(ids.map((id) => String(id || '').trim()).filter(Boolean)));
};

const sortNewestRecords = (records = []) => [...records].sort((left, right) => (
    dateValueMillis(right.updatedAt || right.dateCreated || right.createdAt) -
    dateValueMillis(left.updatedAt || left.dateCreated || left.createdAt)
));

const estimateAmountCents = (estimate = {}) => {
    const rate = Number(estimate.rate || estimate.amount || 0);
    if (!rate) return 0;
    return estimate.leadId && !estimate.jobId ? Math.round(rate * 100) : rate;
};

const jobAmountCents = (job = {}) => (
    Number(
        job.estimateTotalCents ??
        job.totalAmountCents ??
        job.rate ??
        0
    ) || 0
);

const PreviewFields = ({ items }) => {
    const visibleItems = items.filter((item) => item.value !== null && item.value !== undefined && item.value !== '');
    if (!visibleItems.length) return null;

    return (
        <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
            {visibleItems.map((item) => (
                <div key={item.label}>
                    <dt className="font-semibold uppercase tracking-wide text-slate-500">{item.label}</dt>
                    <dd className="mt-1 text-slate-800">{item.value}</dd>
                </div>
            ))}
        </dl>
    );
};

const LinkedWorkRow = ({ icon: Icon, title, badge, helper, actions = [], children }) => (
    <div className="py-4 first:pt-0 last:pb-0">
        <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600">
                <Icon className="text-base" />
            </div>
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-bold text-slate-900">{title}</h4>
                    {badge && (
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${badge.className}`}>
                            {badge.label}
                        </span>
                    )}
                </div>

                {helper && <p className="mt-1 text-sm text-slate-600">{helper}</p>}
                {children}
                {actions.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                        {actions.map(({ label, to, onClick }) => (
                            to ? (
                                <Link key={to} to={to} className={workspaceButtonClass()}>
                                    {label}
                                </Link>
                            ) : (
                                <button key={label} type="button" onClick={onClick} className={workspaceButtonClass()}>
                                    {label}
                                </button>
                            )
                        ))}
                    </div>
                )}
            </div>
        </div>
    </div>
);

const formatEstimateDate = (value) => {
    if (!value) return 'N/A';
    const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
    if (Number.isNaN(date.getTime())) return 'N/A';
    return format(date, 'PPP');
};

const agreementAmountCents = (agreement = {}) => (
    Number(
        agreement.totalAmountCents ??
        agreement.rateAmountCents ??
        agreement.subtotalAmountCents ??
        agreement.amountCents ??
        0
    ) || 0
);

const agreementHasTerms = (agreement = {}) => (
    Boolean(String(agreement.terms || '').trim()) ||
    (Array.isArray(agreement.termsList) && agreement.termsList.length > 0)
);

const agreementIsAccepted = (agreement = {}) => (
    normalizeAgreementStatusKey(agreement.status) === normalizeAgreementStatusKey(SalesAgreementStatus.accepted)
);

const agreementCanSend = (agreement = {}) => (
    Boolean(agreement?.id) &&
    !agreementIsAccepted(agreement) &&
    !terminalAgreementStatusKeys.has(normalizeAgreementStatusKey(agreement.status)) &&
    Array.isArray(agreement.lineItems) &&
    agreement.lineItems.length > 0 &&
    agreementHasTerms(agreement)
);

const agreementCanAccept = (agreement = {}) => (
    Boolean(agreement?.id) &&
    !agreementIsAccepted(agreement) &&
    !terminalAgreementStatusKeys.has(normalizeAgreementStatusKey(agreement.status))
);

const agreementWasSent = (agreement = {}) => (
    Boolean(
        agreement.sentAt ||
        agreement.emailDelivery?.lastSentAt ||
        agreement.emailDelivery?.sentAt ||
        ['sent', 'revised'].includes(normalizeAgreementStatusKey(agreement.status))
    )
);

const isLeadServiceEstimateVisit = (visit = {}) => {
    const useCase = String(visit.serviceStopTypeUseCaseRawValue || '').trim();
    const typeId = String(visit.typeId || '').trim();
    const normalizedType = String(visit.type || '').trim().toLowerCase();

    return (
        useCase === SERVICE_STOP_TYPE_USE_CASES.serviceEstimate ||
        useCase === 'serviceEstimate' ||
        useCase === 'serviceAgreementEstimate' ||
        useCase === 'estimate' ||
        typeId === 'initialEstimate' ||
        typeId === 'system_service_estimate_stop' ||
        typeId === 'system_service_agreement_estimate_service_stop' ||
        normalizedType.includes('service estimate') ||
        normalizedType.includes('service agreement estimate') ||
        normalizedType.includes('initial estimate') ||
        normalizedType.includes('pre estimate') ||
        normalizedType.includes('pre-estimate') ||
        normalizedType === 'estimate'
    );
};

const buildServiceAgreementDraftPath = ({
    lead = {},
    customerId = '',
    serviceLocationId = '',
    serviceStopId = '',
} = {}) => {
    const params = new URLSearchParams();
    if (lead.id) params.set('leadId', lead.id);
    if (customerId) params.set('customerId', customerId);
    if (serviceLocationId) params.set('serviceLocationId', serviceLocationId);
    if (serviceStopId) params.set('serviceStopId', serviceStopId);

    return `/company/sales/agreements/new${params.toString() ? `?${params.toString()}` : ''}`;
};

const getVisitBadge = (visit) => {
    if (!visit) return null;
    if (visit.operationStatus === SERVICE_STOP_OPERATION_STATUS.finished || visit.endTime) {
        return { label: 'Completed', className: 'bg-green-100 text-green-800' };
    }
    if (visit.startTime) {
        return { label: 'In Progress', className: 'bg-blue-100 text-blue-800' };
    }
    if (visit.operationStatus === SERVICE_STOP_OPERATION_STATUS.skipped) {
        return { label: 'Skipped', className: 'bg-gray-100 text-gray-800' };
    }
    return { label: 'Scheduled', className: 'bg-yellow-100 text-yellow-800' };
};

export default function LeadDetail() {
    const { leadId } = useParams();
    const { recentlySelectedCompany, user, dataBaseUser } = useContext(Context);
    return (
        <LeadDetailView
            key={`${recentlySelectedCompany}:${leadId}`}
            leadId={leadId}
            recentlySelectedCompany={recentlySelectedCompany}
            user={user}
            dataBaseUser={dataBaseUser}
        />
    );
}

function LeadDetailView({ leadId, recentlySelectedCompany, user, dataBaseUser }) {
    const navigate = useNavigate();
    const { can, requirePermission } = useCompanyPermissions();
    const db = getFirestore();

    const [lead, setLead] = useState(null);
    const [estimate, setEstimate] = useState(null);
    const [loading, setLoading] = useState(true);
    const [estimateVisit, setEstimateVisit] = useState(null);
    const [linkedAgreement, setLinkedAgreement] = useState(null);
    const [linkedJobs, setLinkedJobs] = useState([]);
    const linkedJob = linkedJobs[0];

    const [savingDescription, setSavingDescription] = useState(false);
    const [descriptionDraft, setDescriptionDraft] = useState('');
    const [savingPrivateNotes, setSavingPrivateNotes] = useState(false);
    const [privateNotesDraft, setPrivateNotesDraft] = useState('');
    const [savedPrivateNotes, setSavedPrivateNotes] = useState(null);
    const [privateNotesDocExists, setPrivateNotesDocExists] = useState(false);
    const [privateNotesLoadError, setPrivateNotesLoadError] = useState('');
    const { questions, error: questionsError } = useLeadIntakeQuestions(db, recentlySelectedCompany);
    const notesChanged = savedPrivateNotes !== null && privateNotesDraft !== savedPrivateNotes.notes;
    const canEditPrivateNotes = can('614') && !privateNotesLoadError;
    const [savingStatus, setSavingStatus] = useState(false);
    const [showCancelReason, setShowCancelReason] = useState(false);
    const [cancelReasonDraft, setCancelReasonDraft] = useState('');
    const [showCancelDialog, setShowCancelDialog] = useState(false);
    const [cancelDialogTargets, setCancelDialogTargets] = useState({});
    const [loadingCancelTargets, setLoadingCancelTargets] = useState(false);
    const [sendingAgreement, setSendingAgreement] = useState(false);
    const [showAgreementSendDialog, setShowAgreementSendDialog] = useState(false);
    const [acceptingAgreement, setAcceptingAgreement] = useState(false);
    const [leadSources, setLeadSources] = useState(DEFAULT_LEAD_SOURCES.map(normalizeLeadSourceItem));
    const [leadSourceDraft, setLeadSourceDraft] = useState('Manual');
    const [newLeadSourceDraft, setNewLeadSourceDraft] = useState('');
    const [savingLeadSource, setSavingLeadSource] = useState(false);

    useEffect(() => {
        if (!recentlySelectedCompany) return;

        const fetchLeadSources = async () => {
            try {
                const sourceSnap = await getDocs(pipelineLeadSourcesRef(recentlySelectedCompany));
                if (sourceSnap.empty) {
                    setLeadSources(DEFAULT_LEAD_SOURCES.map(normalizeLeadSourceItem));
                    return;
                }

                setLeadSources(
                    sourceSnap.docs
                        .map((sourceDoc, index) => normalizeLeadSourceItem({ id: sourceDoc.id, ...sourceDoc.data() }, index * 10))
                        .filter((source) => source.active !== false)
                        .sort((left, right) => Number(left.sortOrder || 0) - Number(right.sortOrder || 0) || left.name.localeCompare(right.name))
                );
            } catch (error) {
                console.error('Error loading lead source list:', error);
            }
        };

        fetchLeadSources();
    }, [recentlySelectedCompany]);

    useEffect(() => {
        if (!leadId || !recentlySelectedCompany) {
            setLoading(false);
            return;
        }

        let active = true;
        const fetchLeadDetails = async () => {
            setLoading(true);
            setEstimate(null);
            setEstimateVisit(null);
            setLinkedAgreement(null);
            setLinkedJobs([]);
            try {
                const leadRef = doc(db, 'homeownerServiceRequests', leadId);
                const docSnap = await getDoc(leadRef);
                if (!active) return;

                if (docSnap.exists() && docSnap.data().companyId === recentlySelectedCompany) {
                    const leadData = docSnap.data();
                    let ownerDetails = {};

                    if (leadData.userId) {
                        const userSnap = await getDoc(doc(db, 'users', leadData.userId));
                        ownerDetails = userSnap.exists() ? userSnap.data() : {};
                    }

                    const enhancedLead = { id: docSnap.id, ...leadData, ownerDetails };
                    const initialDescription = String(leadData.serviceDescription || '');
                    setLead(enhancedLead);
                    setDescriptionDraft(initialDescription);
                    setLeadSourceDraft(leadData.leadSource || leadData.marketingSource || leadData.sourceLabel || leadData.source || 'Manual');
                    setCancelReasonDraft(leadData.lostReason || leadData.cancelReason || leadData.statusChangeReason || '');

                    try {
                        const privateNotesSnap = await getDoc(doc(db, 'companies', recentlySelectedCompany, 'leadPrivateNotes', leadId));
                        if (!active) return;
                        const privateNotes = readPrivateNotes(privateNotesSnap.data());
                        setPrivateNotesDocExists(privateNotesSnap.exists());
                        setPrivateNotesDraft(privateNotes.notes);
                        setSavedPrivateNotes(privateNotes);
                    } catch (error) {
                        if (active) setPrivateNotesLoadError(userFacingErrorMessage(error, 'Could not load private notes.'));
                    }

                    if (leadData.estimateId) {
                        const estimateRef = doc(db, 'contracts', leadData.estimateId);
                        const estimateSnap = await getDoc(estimateRef);
                        if (estimateSnap.exists()) {
                            setEstimate({ id: estimateSnap.id, ...estimateSnap.data() });
                        }
                    }

                    const estimateStopId = leadData.serviceEstimateServiceStopId || leadData.initialEstimateServiceStopId || '';
                    let matchedEstimateVisit = null;

                    if (estimateStopId) {
                        const stopSnap = await getDoc(
                            doc(
                                db,
                                'companies',
                                recentlySelectedCompany,
                                'serviceStops',
                                estimateStopId
                            )
                        );

                        if (stopSnap.exists()) {
                            matchedEstimateVisit = { id: stopSnap.id, ...stopSnap.data() };
                        }
                    }

                    if (!matchedEstimateVisit) {
                        const visitQuery = query(
                            collection(db, 'companies', recentlySelectedCompany, 'serviceStops'),
                            where('leadId', '==', leadId)
                        );
                        const visitSnap = await getDocs(visitQuery);

                        if (!visitSnap.empty) {
                            const visitDocs = visitSnap.docs.map((visitDoc) => ({
                                id: visitDoc.id,
                                ...visitDoc.data(),
                            }));
                            matchedEstimateVisit = visitDocs.find(isLeadServiceEstimateVisit) || null;
                        }
                    }

                    setEstimateVisit(matchedEstimateVisit);

                    try {
                        const jobRecordsById = new Map();
                        const addJobRecord = (jobSnap) => {
                            if (!jobSnap?.exists?.()) return;
                            jobRecordsById.set(jobSnap.id, { id: jobSnap.id, ...jobSnap.data() });
                        };

                        const explicitJobIds = leadJobIds(leadData);
                        if (explicitJobIds.length) {
                            const jobSnaps = await Promise.all(explicitJobIds.map((jobIdValue) => (
                                getDoc(doc(db, 'companies', recentlySelectedCompany, 'workOrders', jobIdValue))
                            )));
                            jobSnaps.forEach(addJobRecord);
                        }

                        const jobQueries = [
                            query(
                                collection(db, 'companies', recentlySelectedCompany, 'workOrders'),
                                where('leadId', '==', leadId)
                            ),
                            query(
                                collection(db, 'companies', recentlySelectedCompany, 'workOrders'),
                                where('sourceLeadId', '==', leadId)
                            ),
                        ];
                        const jobQuerySnaps = await Promise.all(jobQueries.map((jobQuery) => getDocs(jobQuery)));
                        jobQuerySnaps.forEach((jobSnap) => jobSnap.docs.forEach(addJobRecord));

                        setLinkedJobs(sortNewestRecords(Array.from(jobRecordsById.values())));
                    } catch (jobError) {
                        console.warn('Unable to load linked job for lead', jobError);
                        setLinkedJobs([]);
                    }

                    try {
                        const explicitAgreementId =
                            leadData.serviceAgreementId ||
                            leadData.salesAgreementId ||
                            leadData.agreementId ||
                            matchedEstimateVisit?.serviceAgreementId ||
                            matchedEstimateVisit?.salesAgreementId ||
                            matchedEstimateVisit?.agreementId ||
                            '';
                        let matchedAgreement = null;

                        if (explicitAgreementId) {
                            const agreementSnap = await getDoc(doc(db, salesCollectionNames.agreements, explicitAgreementId));
                            if (agreementSnap.exists()) {
                                const agreementData = agreementSnap.data();
                                if (!agreementData.companyId || agreementData.companyId === recentlySelectedCompany) {
                                    matchedAgreement = { id: agreementSnap.id, ...agreementData };
                                }
                            }
                        }

                        if (!matchedAgreement) {
                            const agreementSnap = await getDocs(query(
                                collection(db, salesCollectionNames.agreements),
                                where('companyId', '==', recentlySelectedCompany),
                                where('leadId', '==', leadId)
                            ));
                            const agreements = agreementSnap.docs
                                .map((agreementDoc) => ({ id: agreementDoc.id, ...agreementDoc.data() }));

                            matchedAgreement = agreements.find((agreement) => !terminalAgreementStatusKeys.has(normalizeAgreementStatusKey(agreement.status))) || agreements[0] || null;
                        }

                        setLinkedAgreement(matchedAgreement);
                    } catch (agreementError) {
                        console.warn('Unable to load linked service agreement for lead', agreementError);
                        setLinkedAgreement(null);
                    }
                } else {
                    toast.error('Lead not found or access denied.');
                    navigate('/company/leads');
                }
            } catch (error) {
                console.error('Error fetching lead details:', error);
                if (active) toast.error(userFacingErrorMessage(error, 'Failed to fetch lead details.'));
            } finally {
                if (active) setLoading(false);
            }
        };

        fetchLeadDetails();
        return () => { active = false; };
    }, [leadId, recentlySelectedCompany, db, navigate]);

    const actorName = `${dataBaseUser?.firstName || ''} ${dataBaseUser?.lastName || ''}`.trim() ||
        user?.displayName ||
        user?.email ||
        '';

    const closeCancelDialog = () => {
        if (savingStatus) return;
        setShowCancelDialog(false);
        setCancelDialogTargets({});
        setLoadingCancelTargets(false);
    };

    const openLeadCancellationDialog = async () => {
        if (!requirePermission("614", "update leads")) return;
        if (!lead || !recentlySelectedCompany) return;

        setShowCancelReason(false);
        setShowCancelDialog(true);
        setCancelDialogTargets({});
        setLoadingCancelTargets(true);

        try {
            const targets = await previewLeadCancellationTargets({
                db,
                companyId: recentlySelectedCompany,
                lead,
            });
            setCancelDialogTargets(targets);
        } catch (error) {
            console.error('Unable to load lead cancellation targets', error);
            toast.error(userFacingErrorMessage(error, 'Could not load linked cleanup options.'));
        } finally {
            setLoadingCancelTargets(false);
        }
    };

    const sendLinkedAgreementEmail = async ({ primaryEmail, additionalEmails = [] } = {}) => {
        if (!linkedAgreement?.id) return;
        if (!can("400")) {
            toast.error('You do not have permission to send service agreements.');
            return;
        }
        if (!agreementCanSend(linkedAgreement)) {
            toast.error(agreementIsAccepted(linkedAgreement)
                ? 'Accepted agreements cannot be resent from this action.'
                : 'Add line items and terms before sending this service agreement.');
            return;
        }

        const recipientEmail = String(primaryEmail || linkedAgreement.email || '').trim();
        if (!recipientEmail) {
            toast.error('Add a recipient email before sending.');
            return;
        }

        setSendingAgreement(true);

        try {
            const sendCallable = httpsCallable(functions, 'sendServiceAgreementEmail');
            const authPayload = await getCallableAuthPayload();
            const result = await sendCallable({
                companyId: linkedAgreement.companyId || recentlySelectedCompany,
                agreementId: linkedAgreement.id,
                agreementBaseUrl: window.location.origin,
                includeInspectionReport: linkedAgreement.emailDelivery?.includeInspectionReport === true || linkedAgreement.includeInspectionReport === true,
                primaryEmail: recipientEmail,
                additionalEmails,
                ...authPayload,
            });

            setLinkedAgreement((current) => current?.id === linkedAgreement.id
                ? {
                    ...current,
                    status: agreementIsAccepted(current) ? current.status : SalesAgreementStatus.sent,
                    email: recipientEmail,
                    emailDelivery: {
                        ...(current.emailDelivery || {}),
                        lastSentAt: new Date(),
                    },
                }
                : current);
            setLead((current) => current
                ? {
                    ...current,
                    serviceAgreementId: linkedAgreement.id,
                    serviceAgreementTitle: linkedAgreement.title || 'Service Agreement',
                    serviceAgreementStatus: agreementIsAccepted(linkedAgreement) ? linkedAgreement.status : SalesAgreementStatus.sent,
                }
                : current);

            if (result.data?.testMode) {
                toast.success(`Test email sent to ${result.data.to}. Customer email saved as ${result.data.intendedTo}.`);
            } else if (result.data?.includeInspectionReport && !result.data?.hasInspectionReport) {
                toast.success('Service agreement sent. No linked inspection report was found yet.');
            } else {
                toast.success(result.data?.message || 'Service agreement email sent.');
            }
            setShowAgreementSendDialog(false);
        } catch (sendError) {
            console.error('Unable to send service agreement from lead', sendError);
            toast.error(userFacingErrorMessage(sendError, sendError.message || 'Failed to send service agreement email.'));
        } finally {
            setSendingAgreement(false);
        }
    };

    const markLinkedAgreementAccepted = async ({ completeLead = true, confirm = true } = {}) => {
        if (!linkedAgreement?.id) return false;
        if (!can("400")) {
            toast.error('You do not have permission to update service agreements.');
            return false;
        }
        if (agreementIsAccepted(linkedAgreement)) return true;
        if (!agreementCanAccept(linkedAgreement)) {
            toast.error(`Agreement status is ${labelize(linkedAgreement.status)}.`);
            return false;
        }

        if (confirm) {
            const confirmed = await appConfirm({
                title: 'Mark Service Agreement Accepted',
                message: `Mark "${linkedAgreement.title || 'Service Agreement'}" accepted${completeLead ? ' and complete this lead' : ''}?`,
                confirmLabel: 'Mark Accepted',
                cancelLabel: 'Keep Editing',
            });
            if (!confirmed) return false;
        }

        setAcceptingAgreement(true);

        try {
            const authPayload = await getCallableAuthPayload();
            const { data } = await httpsCallable(functions, 'acceptSalesServiceAgreement')({
                ...authPayload,
                agreementId: linkedAgreement.id, companyId: recentlySelectedCompany,
                acceptanceSource: 'customerOffline', acceptanceNote: 'Office recorded customer acceptance from the lead.',
                acceptedByName: actorName, signatureName: actorName, acceptedTerms: true, acceptedPricing: true,
                acceptedAutopayNotice: true, customerBillingPreference: 'requestInvoice',
                completeLinkedLead: completeLead,
            });
            const updates = [];

            if (estimateVisit?.id) {
                updates.push(updateDoc(doc(db, 'companies', recentlySelectedCompany, 'serviceStops', estimateVisit.id), {
                    serviceAgreementId: linkedAgreement.id,
                    serviceAgreementTitle: linkedAgreement.title || 'Service Agreement',
                    serviceAgreementStatus: SalesAgreementStatus.accepted,
                    serviceAgreementAcceptedAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                }));
            }

            if (completeLead) {
                updates.push(updateDoc(doc(db, 'homeownerServiceRequests', leadId), {
                    status: 'Completed',
                    leadStatus: 'Completed',
                    serviceAgreementId: linkedAgreement.id,
                    serviceAgreementTitle: linkedAgreement.title || 'Service Agreement',
                    serviceAgreementStatus: SalesAgreementStatus.accepted,
                    serviceAgreementAcceptedAt: serverTimestamp(),
                    dateCompleted: serverTimestamp(),
                    lostReason: '',
                    cancelReason: '',
                    statusChangeReason: '',
                    updatedAt: serverTimestamp(),
                }));
            }

            await Promise.all(updates);

            setLinkedAgreement((current) => current?.id === linkedAgreement.id
                ? {
                    ...current,
                    status: SalesAgreementStatus.accepted,
                    acceptedAt: new Date(),
                    acceptedByUserId: user?.uid || user?.id || '',
                    acceptedByUserName: actorName,
                    acceptedByEmail: user?.email || dataBaseUser?.email || '',
                    acceptedSource: 'customerOffline',
                    billingSubscriptionId: data?.billingSubscriptionId || current.billingSubscriptionId || '',
                }
                : current);
            setLead((current) => current
                ? {
                    ...current,
                    ...(completeLead ? { status: 'Completed', leadStatus: 'Completed' } : {}),
                    serviceAgreementId: linkedAgreement.id,
                    serviceAgreementTitle: linkedAgreement.title || 'Service Agreement',
                    serviceAgreementStatus: SalesAgreementStatus.accepted,
                    lostReason: completeLead ? '' : current.lostReason,
                    cancelReason: completeLead ? '' : current.cancelReason,
                }
                : current);

            if (completeLead) setCancelReasonDraft('');
            toast.success(completeLead
                ? 'Service agreement accepted and lead completed.'
                : 'Service agreement marked accepted.');
            return true;
        } catch (acceptError) {
            console.error('Unable to mark service agreement accepted from lead', acceptError);
            toast.error(userFacingErrorMessage(acceptError, acceptError.message || 'Failed to mark service agreement accepted.'));
            return false;
        } finally {
            setAcceptingAgreement(false);
        }
    };

    const confirmLeadCancellation = async ({ reason, options }) => {
        if (!requirePermission("614", "update leads")) return;
        if (!lead || !recentlySelectedCompany) return;

        const originalLead = lead;
        setSavingStatus(true);
        setLead(prev => ({ ...prev, status: 'Cancelled', leadStatus: 'Cancelled' }));

        try {
            const result = await cancelLeadWithOptions({
                db,
                companyId: recentlySelectedCompany,
                lead,
                reason: reason || cancelReasonDraft || 'Marked cancelled from lead detail.',
                targets: cancelDialogTargets,
                options,
                actor: {
                    id: user?.uid || user?.id || '',
                    name: actorName,
                    email: user?.email || dataBaseUser?.email || '',
                },
            });

            setLead(prev => ({
                ...prev,
                status: 'Cancelled',
                leadStatus: 'Cancelled',
                lostReason: result.reason,
                cancelReason: result.reason,
                statusChangeReason: result.reason,
                serviceAgreementId: result.targets?.agreement?.id || prev.serviceAgreementId || '',
                serviceAgreementStatus: result.agreementRejected ? 'rejected' : prev.serviceAgreementStatus,
            }));
            setCancelReasonDraft(result.reason);
            setShowCancelReason(false);
            if (result.serviceStopDeleted) setEstimateVisit(null);

            const cleanupMessages = [
                result.serviceStopDeleted ? 'service stop deleted' : '',
                result.customerInactive ? 'customer made inactive' : '',
                result.agreementRejected ? 'agreement rejected' : '',
            ].filter(Boolean);
            toast.success(cleanupMessages.length
                ? `Lead cancelled; ${cleanupMessages.join(', ')}.`
                : 'Status updated to Cancelled');
            setShowCancelDialog(false);
            setCancelDialogTargets({});
        } catch (error) {
            setLead(originalLead);
            toast.error(userFacingErrorMessage(error, error.message || 'Failed to update status.'));
        } finally {
            setSavingStatus(false);
        }
    };

    const handleStatusChange = async (newStatus, options = {}) => {
        if (!requirePermission("614", "update leads")) return;
        if (newStatus === 'Cancelled' && !options.skipCancellationDialog) {
            if (normalizeLeadCancellationKey(status) === 'cancelled') {
                setShowCancelReason(true);
                return;
            }
            await openLeadCancellationDialog();
            return;
        }
        if (newStatus === 'Completed' && linkedAgreement?.id && !agreementIsAccepted(linkedAgreement)) {
            if (!agreementWasSent(linkedAgreement) && agreementCanSend(linkedAgreement)) {
                setShowAgreementSendDialog(true);
                toast('Send the service agreement first. Once the customer accepts, mark the lead completed.');
                return;
            }
            const accepted = await markLinkedAgreementAccepted({ completeLead: false, confirm: true });
            if (!accepted) return;
        }

        const leadRef = doc(db, 'homeownerServiceRequests', leadId);
        const originalStatus = lead.status;
        const originalReason = lead.lostReason || lead.cancelReason || lead.statusChangeReason || '';
        const reason = options.reason || cancelReasonDraft.trim();

        setSavingStatus(true);
        setLead(prev => ({ ...prev, status: newStatus }));

        try {
            const updates = {
                status: newStatus,
                leadStatus: newStatus,
                updatedAt: serverTimestamp(),
            };

            switch (newStatus) {
                case 'Pending':
                    updates.dateCompleted = null;
                    updates.lostReason = "";
                    updates.cancelReason = "";
                    break;
                case 'In Progress':
                    updates.dateCompleted = null;
                    updates.lostReason = "";
                    updates.cancelReason = "";
                    break;
                case 'Completed':
                    updates.dateCompleted = new Date();
                    updates.lostReason = "";
                    updates.cancelReason = "";
                    if (linkedAgreement?.id) {
                        updates.serviceAgreementId = linkedAgreement.id;
                        updates.serviceAgreementTitle = linkedAgreement.title || 'Service Agreement';
                        updates.serviceAgreementStatus = SalesAgreementStatus.accepted;
                        updates.serviceAgreementAcceptedAt = serverTimestamp();
                    }
                    break;
                case 'Cancelled':
                    updates.dateCompleted = new Date();
                    updates.lostReason = reason;
                    updates.cancelReason = reason;
                    updates.statusChangeReason = reason;
                    updates.lostAt = serverTimestamp();
                    break;
                default:
                    break;
            }
            await updateDoc(leadRef, updates);
            setLead(prev => ({ ...prev, ...updates, status: newStatus }));
            setCancelReasonDraft(newStatus === 'Cancelled' ? reason : '');
            setShowCancelReason(false);
            toast.success(`Status updated to ${newStatus}`);
        } catch (error) {
            setLead(prev => ({ ...prev, status: originalStatus, lostReason: originalReason }));
            toast.error(userFacingErrorMessage(error, 'Failed to update status.'));
        } finally {
            setSavingStatus(false);
        }
    };

    const saveLeadSource = async (nextSource = leadSourceDraft) => {
        if (!requirePermission("614", "update leads")) return;
        if (!lead || !recentlySelectedCompany) return;

        const cleanSource = String(nextSource || '').trim();
        if (!cleanSource || cleanSource === (lead.leadSource || lead.marketingSource || lead.sourceLabel || lead.source || '')) return;

        setSavingLeadSource(true);
        try {
            const sourceRef = doc(pipelineLeadSourcesRef(recentlySelectedCompany), leadSourceId(cleanSource));
            await setDoc(sourceRef, {
                id: leadSourceId(cleanSource),
                name: cleanSource,
                sortOrder: leadSources.length ? Math.max(...leadSources.map((source) => Number(source.sortOrder || 0))) + 10 : 10,
                active: true,
                updatedAt: serverTimestamp(),
                createdAt: serverTimestamp(),
            }, { merge: true });
            await updateDoc(doc(db, 'homeownerServiceRequests', leadId), {
                leadSource: cleanSource,
                marketingSource: cleanSource,
                updatedAt: serverTimestamp(),
            });
            setLead((current) => ({ ...current, leadSource: cleanSource, marketingSource: cleanSource }));
            setLeadSourceDraft(cleanSource);
            setLeadSources((current) => {
                const id = leadSourceId(cleanSource);
                if (current.some((source) => source.id === id)) return current;
                return [...current, normalizeLeadSourceItem({ id, name: cleanSource, sortOrder: current.length * 10 + 10 })]
                    .sort((left, right) => Number(left.sortOrder || 0) - Number(right.sortOrder || 0) || left.name.localeCompare(right.name));
            });
            toast.success('Lead source saved.');
        } catch (error) {
            console.error('Error saving lead source:', error);
            toast.error(userFacingErrorMessage(error, 'Could not save lead source.'));
        } finally {
            setSavingLeadSource(false);
        }
    };

    const handleAddLeadSource = async () => {
        const nextSource = newLeadSourceDraft.trim();
        if (!nextSource) return;
        setNewLeadSourceDraft('');
        await saveLeadSource(nextSource);
    };

    const savePrivateNotes = async () => {
        if (!lead || !recentlySelectedCompany || !notesChanged || savingPrivateNotes || privateNotesLoadError) return;
        if (!requirePermission("614", "update leads")) return;

        setSavingPrivateNotes(true);
        try {
            const privateNotesRef = doc(
                db,
                'companies',
                recentlySelectedCompany,
                'leadPrivateNotes',
                leadId
            );
            const payload = {
                id: leadId,
                leadId,
                companyId: recentlySelectedCompany,
                ...privateNotesWriteFields(privateNotesDraft, savedPrivateNotes),
                visibility: 'companyOnly',
                updatedAt: serverTimestamp(),
            };

            if (!privateNotesDocExists) {
                payload.createdAt = serverTimestamp();
            }

            await setDoc(privateNotesRef, payload, { merge: true });
            setPrivateNotesDocExists(true);
            setSavedPrivateNotes({ notes: privateNotesDraft, hasLegacyIntakeAnswers: false });
            toast.success('Private notes saved.');
        } catch (error) {
            console.error('Error updating private lead notes:', error);
            toast.error(userFacingErrorMessage(error, 'Failed to save private notes.'));
        } finally {
            setSavingPrivateNotes(false);
        }
    };

    const saveDescription = async () => {
        if (!requirePermission("614", "update leads")) return;
        if (!lead) return;

        const nextDescription = descriptionDraft;
        const currentDescription = lead.serviceDescription || '';

        if (nextDescription === currentDescription) return;

        setSavingDescription(true);
        try {
            const leadRef = doc(db, 'homeownerServiceRequests', leadId);
            await updateDoc(leadRef, {
                serviceDescription: nextDescription,
            });

            setLead((prev) => ({
                ...prev,
                serviceDescription: nextDescription,
            }));

            toast.success('Description updated.');
        } catch (error) {
            console.error('Error updating description:', error);
            toast.error(userFacingErrorMessage(error, 'Failed to update description.'));
        } finally {
            setSavingDescription(false);
        }
    };

    if (loading) {
        return (
            <div className="flex justify-center items-center h-screen">
                <ClipLoader size={50} />
            </div>
        );
    }

    if (!lead) {
        return (
            <div className="text-center p-12">
                <h2 className="text-xl font-semibold">Lead not found</h2>
                <Link to="/company/leads" className="text-blue-600 hover:underline">
                    Return to Leads
                </Link>
            </div>
        );
    }

    const {
        serviceName,
        createdAt,
        status,
        ownerDetails = {},
        serviceLocationAddress,
        source,
        customerId,
        customerName,
        creatorName,
        homeownerName,
        homeownerEmail,
        homeownerPhone
    } = lead;
    const activeLeadSource = lead.leadSource || lead.marketingSource || lead.sourceLabel || source || 'N/A';
    const contactName = compactText(customerName, ownerDetails.displayName, homeownerName);
    const homeownerDisplayName = compactText(homeownerName, ownerDetails.displayName, customerName);
    const contactEmail = compactText(ownerDetails.email, homeownerEmail);
    const contactPhone = compactText(ownerDetails.phoneNumber, ownerDetails.phone, homeownerPhone);
    const formattedServiceAddress = formatServiceAddress(serviceLocationAddress);
    const createdByDisplayName = compactText(creatorName, lead.createdByName, lead.createdByUserName, lead.creatorEmail);
    const isMurdockHqLead = lead.requestOrigin === 'murdockHqEmail';
    const publicIntake = lead.publicLeadIntake || lead.leadIntake || {};
    const publicBodiesOfWater = Array.isArray(publicIntake.bodiesOfWater) ? publicIntake.bodiesOfWater : [];
    const publicEquipment = [
        ...(Array.isArray(publicIntake.equipment) ? publicIntake.equipment : []),
        ...publicBodiesOfWater.flatMap((body) => Array.isArray(body.equipment) ? body.equipment : []),
    ];
    const hasPublicIntakeDetails = Boolean(
        lead.publicLead ||
        source === 'Public' ||
        publicIntake.preferredContactMethod ||
        publicIntake.serviceType ||
        publicBodiesOfWater.length ||
        publicEquipment.length
    );
    const linkedCustomerId = customerId || lead.companyCustomerId || '';
    const linkedServiceLocationId = lead.companyServiceLocationId || lead.serviceLocationId || '';
    const leadContextState = {
        leadContext: {
            id: lead.id,
            source: lead.source || '',
            status: lead.status || '',
            serviceName: lead.serviceName || '',
            serviceDescription: lead.serviceDescription || '',
            customerId: linkedCustomerId,
            customerName: lead.customerName || '',
            serviceLocationId: linkedServiceLocationId,
        },
    };
    const buildCreateJobPath = () => {
        const basePath = `/company/jobs/createNew/${linkedCustomerId}`;
        return linkedServiceLocationId ? `${basePath}/${linkedServiceLocationId}` : basePath;
    };
    const buildServiceStopSchedulerPath = (category = 'serviceAgreementEstimate') => {
        const params = new URLSearchParams({
            leadId: lead.id,
            category,
        });

        if (linkedCustomerId) params.set('customerId', linkedCustomerId);
        if (linkedServiceLocationId) params.set('serviceLocationId', linkedServiceLocationId);

        return `/company/serviceStops/createNew?${params.toString()}`;
    };
    const serviceEstimateSchedulerPath = buildServiceStopSchedulerPath('serviceAgreementEstimate');
    const serviceAgreementDraftPath = buildServiceAgreementDraftPath({
        lead,
        customerId: linkedCustomerId,
        serviceLocationId: linkedServiceLocationId,
        serviceStopId: estimateVisit?.id || '',
    });

    const handleCreateJobFromLead = () => {
        if (!linkedCustomerId) {
            toast.error('Create a customer before creating a job from this lead.');
            return;
        }

        navigate(buildCreateJobPath(), {
            state: leadContextState,
        });
    };

    const handleScheduleEstimateVisitFromLead = () => {
        if (!linkedCustomerId) {
            toast.error('Create a customer before scheduling a service stop from this lead.');
            return;
        }

        navigate(serviceEstimateSchedulerPath, { state: leadContextState });
    };

    const handleCreateServiceAgreementFromLead = () => {
        if (!linkedCustomerId) {
            toast.error('Create a customer before creating a service agreement from this lead.');
            return;
        }

        navigate(serviceAgreementDraftPath, { state: leadContextState });
    };

    const getLinkedWork = () => {
        const conversionActions = !linkedCustomerId && can('612')
            ? [{ label: 'Convert Lead to Customer', to: `/company/customers/create-from-lead/${lead.id}` }]
            : [];

        const canViewJobs = ['20', '22', '24'].some(can);
        const canViewServiceStops = ['240', '242', '244'].some(can);
        const canViewServiceAgreements = ['404', SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID].some(can);
        const canCreateServiceAgreements = ['404', CREATE_SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID].some(can);
        const canShowJobRow = canViewJobs && (linkedCustomerId || linkedJob?.id);
        const canShowEstimateRow = estimate?.id || (canViewServiceStops && (linkedCustomerId || estimateVisit?.id));
        const canShowAgreementRow = (canViewServiceAgreements || canCreateServiceAgreements) &&
            (linkedCustomerId || linkedAgreement?.id);

        const jobActions = linkedJob?.id
            ? canViewJobs
                ? [{
                    label: 'View Job',
                    to: `/company/jobs/detail/${linkedJob.id}`,
                    icon: FaExternalLinkAlt,
                }]
                : []
            : linkedCustomerId && can("22")
                ? [{
                    label: 'Create Job',
                    onClick: handleCreateJobFromLead,
                }]
                : [];

        const estimateActions = [];
        if (estimate?.id) {
            estimateActions.push({
                label: 'View Estimate',
                to: `/company/contract/detail/${estimate.id}`,
                icon: FaExternalLinkAlt,
            });
        }
        if (estimateVisit?.id && canViewServiceStops) {
            estimateActions.push({
                label: 'View Estimate Visit',
                to: `/company/serviceStops/detail/${estimateVisit.id}`,
                icon: FaExternalLinkAlt,
            });
        }
        if (!estimate?.id && !estimateVisit?.id && linkedCustomerId && can("242")) {
            estimateActions.push({
                label: 'Schedule Estimate',
                onClick: handleScheduleEstimateVisitFromLead,
            });
        }

        const statusKey = normalizeAgreementStatusKey(linkedAgreement?.status);
        const accepted = agreementIsAccepted(linkedAgreement || {});
        const sentAt = linkedAgreement?.sentAt || linkedAgreement?.emailDelivery?.lastSentAt || linkedAgreement?.emailDelivery?.sentAt;
        const acceptedAt = linkedAgreement?.acceptedAt;
        const agreementActions = [];

        if (linkedAgreement?.id && canViewServiceAgreements) {
            agreementActions.push({
                label: 'View Agreement',
                to: `/company/sales/agreements/${linkedAgreement.id}`,
                icon: FaExternalLinkAlt,
            });
        }
        if (!linkedAgreement?.id && linkedCustomerId && canCreateServiceAgreements) {
            agreementActions.push({
                label: 'Create Service Agreement',
                onClick: handleCreateServiceAgreementFromLead,
            });
        }
        const agreementMenuActions = [...agreementActions];
        if (linkedAgreement?.id && can('400')) {
            const sendDisabled = !agreementCanSend(linkedAgreement) || sendingAgreement || acceptingAgreement;
            const acceptDisabled = !agreementCanAccept(linkedAgreement) || sendingAgreement || acceptingAgreement;
            const sentBefore = agreementWasSent(linkedAgreement);
            agreementMenuActions.push(
                {
                    label: sendingAgreement ? 'Sending...' : sentBefore ? 'Resend Agreement' : 'Send Agreement',
                    onClick: () => setShowAgreementSendDialog(true),
                    disabled: sendDisabled,
                    title: sendDisabled && !sendingAgreement ? 'Agreement must be active and include line items and terms before sending.' : undefined,
                    icon: FaEnvelope,
                },
                {
                    label: acceptingAgreement ? 'Accepting...' : accepted ? 'Accepted' : 'Mark Accepted',
                    onClick: () => markLinkedAgreementAccepted({ completeLead: true, confirm: true }),
                    disabled: acceptDisabled,
                    title: acceptDisabled && !acceptingAgreement ? 'Agreement is already final.' : undefined,
                    icon: FaCheckCircle,
                },
            );
        }

        const actions = [...conversionActions, ...estimateActions, ...agreementMenuActions, ...jobActions];
        if (!canShowJobRow && !canShowEstimateRow && !canShowAgreementRow && !conversionActions.length) {
            return { actions, panel: null };
        }

        const panel = (
            <section className={panelClass} aria-labelledby="lead-linked-work">
                <h3 id="lead-linked-work" className="text-lg font-semibold text-gray-800">Linked Work</h3>
                <div className="mt-4 divide-y divide-slate-200">
                    {canShowEstimateRow && (
                        <LinkedWorkRow
                            icon={FaCalendarAlt}
                            title="Estimate"
                            badge={estimate?.id
                                ? { label: labelize(estimate.status || 'Pending'), className: 'bg-yellow-100 text-yellow-800' }
                                : estimateVisit?.id
                                    ? getVisitBadge(estimateVisit)
                                    : { label: 'Not scheduled', className: 'bg-slate-100 text-slate-700' }}
                            helper={estimate?.id
                                ? estimate.notes || ''
                                : estimateVisit?.id
                                    ? estimateVisit.description || ''
                                    : 'No estimate visit or estimate is linked yet.'}
                            actions={estimateActions}
                        >
                            {(estimate?.id || estimateVisit?.id) && (
                                <PreviewFields
                                    items={[
                                        estimate?.id ? { label: 'Amount', value: formatCurrency(estimateAmountCents(estimate)) } : null,
                                        estimate?.id ? { label: 'Accept By', value: formatEstimateDate(estimate.lastDateToAccept) } : null,
                                        estimateVisit?.id ? { label: 'Visit Type', value: estimateVisit.type || SERVICE_ESTIMATE_VISIT_LABEL } : null,
                                        estimateVisit?.id ? { label: 'Scheduled', value: formatDateValue(estimateVisit.serviceDate) } : null,
                                        estimateVisit?.id ? { label: 'Technician', value: estimateVisit.tech || 'Unassigned' } : null,
                                    ].filter(Boolean)}
                                />
                            )}
                        </LinkedWorkRow>
                    )}

                    {canShowAgreementRow && (
                        <LinkedWorkRow
                            icon={FaFileSignature}
                            title="Service Agreement"
                            badge={linkedAgreement?.id
                                ? {
                                    label: labelize(linkedAgreement.status || 'Draft'),
                                    className: accepted
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : terminalAgreementStatusKeys.has(statusKey)
                                            ? 'bg-rose-100 text-rose-800'
                                            : 'bg-blue-100 text-blue-800',
                                }
                                : { label: 'Not created', className: 'bg-slate-100 text-slate-700' }}
                            helper={linkedAgreement?.id ? linkedAgreement.title : 'No linked service agreement yet.'}
                            actions={agreementActions}
                        >
                            {linkedAgreement?.id && (
                                <PreviewFields
                                    items={[
                                        { label: 'Amount', value: formatCurrency(agreementAmountCents(linkedAgreement)) },
                                        { label: 'Sent', value: formatAgreementDate(sentAt) || 'Not sent' },
                                        { label: 'Accepted', value: formatAgreementDate(acceptedAt) || 'Not accepted' },
                                    ]}
                                />
                            )}
                        </LinkedWorkRow>
                    )}

                    {canShowJobRow && (
                        <LinkedWorkRow
                            icon={FaBriefcase}
                            title="Job"
                            badge={linkedJob?.id
                                ? { label: linkedJob.operationStatus || 'Open', className: 'bg-blue-100 text-blue-800' }
                                : { label: 'Not created', className: 'bg-slate-100 text-slate-700' }}
                            helper={linkedJob?.id ? linkedJob.description : 'No linked job yet.'}
                            actions={[
                                ...jobActions,
                                ...linkedJobs.slice(1).map((job, index) => ({
                                    label: `View ${displayRecordReference(job, `Job ${index + 2}`)}`,
                                    to: `/company/jobs/detail/${job.id}`,
                                })),
                            ]}
                        >
                            {linkedJob?.id && (
                                <PreviewFields
                                    items={[
                                        { label: 'Job reference', value: displayRecordReference(linkedJob, '') },
                                        { label: 'Billing', value: linkedJob.billingStatus || 'Draft' },
                                        { label: 'Created', value: formatDateValue(linkedJob.dateCreated || linkedJob.createdAt) },
                                        { label: 'Admin', value: linkedJob.adminName || 'Unassigned' },
                                        { label: 'Price', value: formatCurrency(jobAmountCents(linkedJob)) },
                                    ]}
                                />
                            )}
                        </LinkedWorkRow>
                    )}

                    {conversionActions.length > 0 && (
                        <LinkedWorkRow
                            icon={FaBriefcase}
                            title="Lead Conversion"
                            badge={{ label: 'Needed', className: 'bg-amber-100 text-amber-800' }}
                            helper="Link this lead to a customer before creating a job, scheduling an estimate, or creating a service agreement."
                            actions={conversionActions}
                        />
                    )}
                </div>
            </section>
        );
        return { actions, panel };
    };

    const linkedWork = getLinkedWork();
    const leadActions = [];
    if (can("614")) {
        leadActions.push({ label: 'Edit Lead', to: `/company/leads/${leadId}/edit` });
    }
    if (linkedCustomerId) {
        leadActions.push({ label: 'View Customer Profile', to: `/company/customers/details/${linkedCustomerId}` });
    }
    leadActions.push(...linkedWork.actions);

    const headerTitle = contactName || serviceName || 'Lead Detail';
    const createdDate = formatDateValue(createdAt, 'PP', '');
    const updatedDate = formatDateValue(lead.updatedAt, 'PPp', '');
    const headerDescription = [
        serviceName && serviceName !== headerTitle && serviceName,
        createdDate && `Created ${createdDate}`,
        updatedDate && `Last updated ${updatedDate}`,
    ].filter(Boolean).join(' · ');
    const contactDetails = [
        { label: 'Homeowner', value: homeownerDisplayName },
        { label: 'Phone', value: contactPhone },
        { label: 'Email', value: contactEmail },
        { label: 'Service Address', value: formattedServiceAddress },
    ];
    if (linkedCustomerId && customerName && customerName !== homeownerDisplayName) {
        contactDetails.unshift({ label: 'Associated Customer', value: customerName });
    }

    return (
        <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
            <div className="w-full space-y-6">
                <WorkspaceRecordHeader title={headerTitle} eyebrow="Lead Detail" description={headerDescription} backLink={{ to: '/company/leads', label: 'Back to Leads' }}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="workspace-status workspace-status-blue">{status || 'Pending'}</span>
                        <LeadActionsMenu actions={leadActions} />
                    </div>
                </WorkspaceRecordHeader>

                <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(380px,0.65fr)]">
                    <section aria-label="Lead and customer details" className="min-w-0 space-y-6">
                        {can("614") && (
                            <section className="min-w-0 rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
                                <h3 id="lead-stage-heading" className="text-base font-semibold text-gray-800">Lead Stage</h3>
                                <div role="group" aria-labelledby="lead-stage-heading" className="mt-2 flex max-w-lg gap-1 sm:gap-2">
                                    {LEAD_STAGE_OPTIONS.map((option) => {
                                        const selected = status === option.value;
                                        return (
                                            <button
                                                key={option.value}
                                                type="button"
                                                onClick={() => handleStatusChange(option.value)}
                                                aria-pressed={selected}
                                                disabled={savingStatus}
                                                title={option.helper}
                                                className={[
                                                    'min-h-10 min-w-0 flex-auto rounded-md border px-0.5 py-1.5 text-center text-[11px] font-semibold leading-tight [overflow-wrap:anywhere] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-1 sm:px-2 sm:text-sm',
                                                    selected
                                                        ? leadStageButtonClasses[option.value]
                                                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                                                ].join(' ')}
                                            >
                                                {option.label}
                                            </button>
                                        );
                                    })}
                                </div>
                                {showCancelReason || status === 'Cancelled' ? (
                                    <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 p-3">
                                        <label className="block text-sm font-semibold text-rose-800">Lost / cancelled reason</label>
                                        <textarea
                                            value={cancelReasonDraft}
                                            onChange={(event) => setCancelReasonDraft(event.target.value)}
                                            rows={3}
                                            className="mt-2 w-full rounded-md border border-rose-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
                                            placeholder="Price, timing, no response, wrong fit..."
                                        />
                                        <button
                                            type="button"
                                            onClick={() => handleStatusChange('Cancelled', { reason: cancelReasonDraft.trim() || 'No reason provided', skipCancellationDialog: true })}
                                            disabled={savingStatus}
                                            className="mt-2 w-full rounded-md bg-rose-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            {savingStatus ? 'Saving...' : 'Save Cancelled Stage'}
                                        </button>
                                    </div>
                                ) : null}
                            </section>
                        )}
                        <section className={panelClass} aria-labelledby="lead-customer-heading">
                            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                                <h2 id="lead-customer-heading" className="text-lg font-bold text-slate-950">Customer &amp; Service Location</h2>
                                {linkedCustomerId && <span className="workspace-status workspace-status-emerald">Customer linked</span>}
                            </div>
                            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                                {contactDetails.map(({ label, value }) => (
                                    <div key={label} className="min-w-0">
                                        <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
                                        <dd className="mt-1 whitespace-pre-line break-words text-sm font-medium text-slate-900">{value || 'N/A'}</dd>
                                    </div>
                                ))}
                            </dl>
                            {!linkedCustomerId && can('612') && can('10') && (
                                <LeadCustomerLink lead={lead} companyId={recentlySelectedCompany} onLinked={updates => setLead(current => ({ ...current, ...updates }))} />
                            )}
                        </section>
                        {linkedWork.panel}
                        <section className={panelClass}>
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    <label htmlFor="leadSharedDescription" className="text-lg font-bold text-slate-950">Shared Description</label>
                                    <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-700">
                                        Visible to homeowner
                                    </span>
                                </div>
                                {can("614") && (
                                    <button
                                        type="button"
                                        onClick={saveDescription}
                                        disabled={savingDescription || descriptionDraft === String(lead.serviceDescription || '')}
                                        className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        {savingDescription ? 'Saving...' : 'Save Description'}
                                    </button>
                                )}
                            </div>
                            <textarea
                                id="leadSharedDescription"
                                rows={5}
                                className="w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-sm leading-6 text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                                placeholder="Optional homeowner-facing summary."
                                value={descriptionDraft}
                                onChange={(event) => setDescriptionDraft(event.target.value)}
                                readOnly={!can("614")}
                                onBlur={() => {
                                    if (can("614") && !savingDescription && descriptionDraft !== String(lead.serviceDescription || '')) {
                                        saveDescription();
                                    }
                                }}
                            />
                        </section>

                        <section className={panelClass}>
                            <h2 className="mb-4 border-b border-slate-200 pb-3 text-lg font-bold text-slate-950">Lead Info</h2>
                            <dl>
                                <dt className="text-sm font-medium text-slate-700">Service Name</dt>
                                <dd className="mt-1 break-words text-sm text-slate-900">{serviceName || 'N/A'}</dd>
                            </dl>
                            {can("614") ? (
                                <div className="mt-4">
                                    <label htmlFor="leadSource" className="block text-sm font-medium text-slate-700">Lead Source</label>
                                    <select
                                        id="leadSource"
                                        value={leadSourceDraft}
                                        onChange={(event) => {
                                            setLeadSourceDraft(event.target.value);
                                            saveLeadSource(event.target.value);
                                        }}
                                        disabled={savingLeadSource}
                                        className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100"
                                    >
                                        {!leadSources.some((item) => item.name === leadSourceDraft) && (
                                            <option value={leadSourceDraft}>{leadSourceDraft}</option>
                                        )}
                                        {leadSources.map((sourceItem) => (
                                            <option key={sourceItem.id || sourceItem.name} value={sourceItem.name}>{sourceItem.name}</option>
                                        ))}
                                    </select>
                                    <div className="mt-2 flex gap-2">
                                        <input
                                            type="text"
                                            aria-label="New lead source"
                                            value={newLeadSourceDraft}
                                            onChange={(event) => setNewLeadSourceDraft(event.target.value)}
                                            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                                            placeholder="Add new source"
                                        />
                                        <button
                                            type="button"
                                            onClick={handleAddLeadSource}
                                            disabled={savingLeadSource}
                                            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            Add
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <dl className="mt-4">
                                    <dt className="text-sm font-medium text-slate-700">Lead Source</dt>
                                    <dd className="mt-1 break-words text-sm text-slate-900">{activeLeadSource}</dd>
                                </dl>
                            )}
                            <dl className="mt-4 grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2">
                                <div>
                                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Submitted</dt>
                                    <dd className="mt-1 text-sm text-slate-900">{formatDateValue(createdAt)}</dd>
                                </div>
                                <div>
                                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Created By</dt>
                                    <dd className="mt-1 break-words text-sm text-slate-900">{createdByDisplayName || 'N/A'}</dd>
                                </div>
                            </dl>
                        </section>
                    </section>
                    <div className="min-w-0 space-y-6">
                        <LeadFollowUp leadId={lead.id} companyId={recentlySelectedCompany} canEdit={can("614")} />
                    </div>
                </div>
                        {hasPublicIntakeDetails && (
                            <div className={panelClass}>
                                <div className="mb-6 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                    <div>
                                        <h3 className="text-xl font-bold text-gray-900">{isMurdockHqLead ? 'Murdock HQ Intake Details' : 'Public Intake Details'}</h3>
                                        <p className="mt-1 text-sm text-gray-600">
                                            {isMurdockHqLead ? 'Imported from the Murdock HQ lead email.' : 'Submitted through the public no-account service request form.'}
                                        </p>
                                    </div>
                                    <span className="rounded-full bg-orange-100 px-3 py-1 text-xs font-semibold text-orange-800">
                                        {isMurdockHqLead ? 'Email' : 'Public form'}
                                    </span>
                                </div>

                                <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                    {publicIntake.serviceType && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Service Type</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.serviceType}</dd>
                                        </div>
                                    )}
                                    {publicIntake.urgency && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Urgency</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.urgency}</dd>
                                        </div>
                                    )}
                                    {publicIntake.preferredContactMethod && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Preferred Contact</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.preferredContactMethod}</dd>
                                        </div>
                                    )}
                                    {publicIntake.bestTimeToContact && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Best Time to Contact</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.bestTimeToContact}</dd>
                                        </div>
                                    )}
                                    {publicIntake.preferredStartDate && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Preferred Start</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.preferredStartDate}</dd>
                                        </div>
                                    )}
                                    {publicIntake.currentProvider && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Current Provider</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.currentProvider}</dd>
                                        </div>
                                    )}
                                    {publicIntake.propertyType && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Property Type</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.propertyType}</dd>
                                        </div>
                                    )}
                                    {publicIntake.treeTypes && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Trees Around Pool</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.treeTypes}</dd>
                                        </div>
                                    )}
                                    {publicIntake.treeDebrisLevel && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Tree Debris Level</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.treeDebrisLevel}</dd>
                                        </div>
                                    )}
                                    {publicIntake.overhangingTrees && (
                                        <div className="md:col-span-2">
                                            <dt className="text-sm font-medium text-gray-500">Overhanging Trees / Landscaping</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.overhangingTrees}</dd>
                                        </div>
                                    )}
                                    {publicIntake.gateCode && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Gate Code</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.gateCode}</dd>
                                        </div>
                                    )}
                                    {publicIntake.petsOnProperty && (
                                        <div>
                                            <dt className="text-sm font-medium text-gray-500">Pets</dt>
                                            <dd className="mt-1 text-base text-gray-900">{publicIntake.petsOnProperty}</dd>
                                        </div>
                                    )}
                                    {publicIntake.accessNotes && (
                                        <div className="md:col-span-2">
                                            <dt className="text-sm font-medium text-gray-500">Access Notes</dt>
                                            <dd className="mt-1 whitespace-pre-wrap text-base text-gray-900">{publicIntake.accessNotes}</dd>
                                        </div>
                                    )}
                                </dl>

                                {publicBodiesOfWater.length > 0 && (
                                    <div className="mt-6">
                                        <h4 className="text-base font-semibold text-gray-900">Pools & Spas</h4>
                                        <div className="mt-3 grid gap-3 md:grid-cols-2">
                                            {publicBodiesOfWater.map((body, index) => (
                                                <div key={body.id || `public-body-${index}`} className="rounded-md border border-gray-200 bg-gray-50 p-4">
                                                    <p className="font-semibold text-gray-900">{body.name || body.type || `Pool / Spa ${index + 1}`}</p>
                                                    <p className="mt-1 text-sm text-gray-600">
                                                        {[body.type, body.sizeCategory, body.gallons ? `${body.gallons} gal` : '', body.waterType, body.condition, body.material].filter(Boolean).join(' / ') || 'No pool details submitted'}
                                                    </p>
                                                    {[body.length, body.width, body.depth].filter(Boolean).length > 0 && (
                                                        <p className="mt-1 text-sm text-gray-600">
                                                            Dimensions: {[body.length ? `${body.length} L` : '', body.width ? `${body.width} W` : '', body.depth ? `${body.depth} D` : ''].filter(Boolean).join(' / ')}
                                                        </p>
                                                    )}
                                                    {body.notes && <p className="mt-2 whitespace-pre-wrap text-sm text-gray-700">{body.notes}</p>}
                                                    {Array.isArray(body.equipment) && body.equipment.length > 0 && (
                                                        <div className="mt-3 space-y-2">
                                                            {body.equipment.map((equipment, equipmentIndex) => (
                                                                <div key={equipment.id || `public-equipment-${index}-${equipmentIndex}`} className="rounded-md bg-white px-3 py-2 text-sm text-gray-700">
                                                                    <span className="font-semibold">{equipment.name || equipment.type || 'Equipment'}</span>
                                                                    {[equipment.make, equipment.model].filter(Boolean).length > 0 && (
                                                                        <span> - {[equipment.make, equipment.model].filter(Boolean).join(' ')}</span>
                                                                    )}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                <section
                    aria-labelledby="leadPrivateNotesLabel"
                    className="flex min-w-0 min-h-[32rem] flex-col rounded-lg border border-amber-200 bg-amber-50 p-5 shadow-sm"
                    onBlur={(event) => {
                        if (canEditPrivateNotes && !event.currentTarget.contains(event.relatedTarget)) savePrivateNotes();
                    }}
                >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            {privateNotesLoadError
                                ? <h2 id="leadPrivateNotesLabel" className="text-lg font-bold text-slate-950">Company Private Notes</h2>
                                : <label id="leadPrivateNotesLabel" htmlFor="leadPrivateNotes" className="text-lg font-bold text-slate-950">Company Private Notes</label>}
                            <span className="rounded-full border border-amber-200 bg-white px-2 py-0.5 text-xs font-semibold text-amber-700">
                                Company only
                            </span>
                        </div>
                        {canEditPrivateNotes && (
                            <button
                                type="button"
                                onClick={savePrivateNotes}
                                disabled={savingPrivateNotes || !notesChanged}
                                className="rounded-md border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {savingPrivateNotes ? 'Saving...' : 'Save Notes'}
                            </button>
                        )}
                    </div>
                    {privateNotesLoadError ? <p role="alert" className="text-sm text-rose-700">{privateNotesLoadError}</p> : (
                        <>
                            {questionsError && !savedPrivateNotes?.hasLegacyIntakeAnswers && canEditPrivateNotes && <p role="status" className="mb-3 text-sm text-amber-800">Could not load intake questions. You can still add private notes.</p>}
                            <LeadPrivateNotesField
                                id="leadPrivateNotes"
                                value={privateNotesDraft}
                                onChange={setPrivateNotesDraft}
                                templateQuestions={savedPrivateNotes?.hasLegacyIntakeAnswers ? undefined : questions}
                                readOnly={!canEditPrivateNotes}
                            />
                        </>
                    )}
                </section>
            </div>
            <LeadCancellationDialog
                lead={showCancelDialog ? lead : null}
                targets={cancelDialogTargets}
                loadingTargets={loadingCancelTargets}
                saving={savingStatus}
                permissions={{
                    canDeleteServiceStop: can("246"),
                    canDeactivateCustomer: can("14"),
                    canRejectAgreement: can("400"),
                }}
	                onClose={closeCancelDialog}
	                onConfirm={confirmLeadCancellation}
	            />
            <ServiceAgreementSendDialog
                agreement={linkedAgreement}
                open={showAgreementSendDialog}
                sending={sendingAgreement}
                includeInspectionReport={linkedAgreement?.emailDelivery?.includeInspectionReport === true || linkedAgreement?.includeInspectionReport === true}
                hasLinkedInspectionReport={Boolean(
                    linkedAgreement?.inspectionReportId ||
                    linkedAgreement?.inspectionReportUrl ||
                    linkedAgreement?.inspectionReportStoragePath ||
                    estimateVisit?.inspectionReportId ||
                    estimateVisit?.inspectionReportUrl
                )}
                onClose={() => {
                    if (!sendingAgreement) setShowAgreementSendDialog(false);
                }}
                onConfirm={sendLinkedAgreementEmail}
            />
	        </div>
	    );
}
