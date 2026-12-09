import { userFacingErrorMessage } from '../../utils/permissionErrors';
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import {
    ArrowRightIcon,
    ChatBubbleLeftRightIcon,
    CheckCircleIcon,
    ClipboardDocumentIcon,
    ClipboardDocumentListIcon,
    EnvelopeIcon,
    GlobeAltIcon,
    MapPinIcon,
    PhoneIcon,
    InformationCircleIcon,
} from '@heroicons/react/24/outline';
import toast from 'react-hot-toast';
import { functions } from '../../utils/config';
import { getCompanyServiceLabels } from '../../utils/companyServices';
import WorkspaceSectionHeader from '../../components/workspace/WorkspaceSectionHeader';
import { workspaceButtonClass } from '../../components/workspace/workspaceStyles';
import CompanyProfileHeader from './CompanyProfileHeader';

const safeExternalHref = (value = '') => {
    const text = String(value || '').trim();
    if (!text) return '';
    if (/^(https?:|mailto:|tel:)/i.test(text)) return text;
    return `https://${text}`;
};

const InfoLink = ({ icon: Icon, label, value, href }) => {
    if (!value) return null;

    const className = 'public-company-item flex min-h-[44px] items-start gap-3 px-3 py-2.5';
    const opensNewTab = /^https?:/i.test(href);
    const content = (
        <>
            <Icon className="mt-0.5 h-4 w-4 flex-none text-[var(--workspace-blue-text)]" aria-hidden="true" />
            <span className="min-w-0">
                <span className="block text-xs font-medium text-[var(--color-text-muted)]">{label}</span>
                <span className="block text-sm font-semibold">{value}</span>
            </span>
        </>
    );

    return href ? (
        <a href={href} target={opensNewTab ? '_blank' : undefined} rel={opensNewTab ? 'noopener noreferrer' : undefined} className={className}>
            {content}
        </a>
    ) : (
        <div className={className}>{content}</div>
    );
};

const ProfilePanel = ({ id, title, icon, children }) => (
    <section className="public-company-panel" aria-labelledby={id}>
        <WorkspaceSectionHeader title={title} icon={icon} headingId={id} />
        <div className="public-company-panel-content">{children}</div>
    </section>
);

export default function CompanyPublicProfile() {
    const { companyId } = useParams();
    const [company, setCompany] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const requestUrl = useMemo(() => (
        companyId && typeof window !== 'undefined'
            ? `${window.location.origin}/request-service/${companyId}`
            : ''
    ), [companyId]);
    const profileUrl = useMemo(() => (
        companyId && typeof window !== 'undefined'
            ? `${window.location.origin}/companies/profile/${companyId}`
            : ''
    ), [companyId]);

    useEffect(() => {
        let cancelled = false;

        const loadCompany = async () => {
            setLoading(true);
            setError('');
            if (!companyId) {
                setError('This company profile link is missing the company id.');
                setLoading(false);
                return;
            }

            try {
                const callable = httpsCallable(functions, 'getPublicLeadIntakeCompany');
                const result = await callable({
                    companyId,
                    baseUrl: window.location.origin,
                });
                const response = result.data || {};

                if (response.status !== 200) {
                    throw new Error(response.error || 'Could not load this company profile.');
                }

                if (!cancelled) setCompany(response.company || {});
            } catch (loadError) {
                console.error('Failed to load public company profile', loadError);
                if (!cancelled) setError(userFacingErrorMessage(loadError, loadError.message || 'Could not load this company profile.'));
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        loadCompany();

        return () => {
            cancelled = true;
        };
    }, [companyId]);

    const copyRequestLink = async () => {
        try {
            await navigator.clipboard.writeText(requestUrl);
            toast.success('Request link copied.');
        } catch (copyError) {
            console.error('Could not copy company request link', copyError);
            toast.error(userFacingErrorMessage(copyError, 'Could not copy the request link.'));
        }
    };

    const copyProfileLink = async () => {
        try {
            await navigator.clipboard.writeText(profileUrl);
            toast.success('Public profile link copied.');
        } catch (copyError) {
            console.error('Could not copy company profile link', copyError);
            toast.error(userFacingErrorMessage(copyError, 'Could not copy the profile link.'));
        }
    };

    if (loading) {
        return (
            <main className="public-company-profile grid place-items-center p-4">
                <p role="status" className="public-company-panel px-6 py-4 text-sm text-[var(--color-text-muted)]">
                    Loading company profile…
                </p>
            </main>
        );
    }

    if (error || !company) {
        return (
            <main className="public-company-profile grid place-items-center p-4">
                <section className="public-company-panel w-full max-w-md space-y-4 p-6">
                    <h1 className="text-xl font-bold">Company profile unavailable</h1>
                    <p role="alert" className="text-sm text-[var(--color-text-muted)]">
                        {error || 'This company profile could not be loaded.'}
                    </p>
                    <Link to="/" className={workspaceButtonClass({ className: 'min-h-[44px]' })}>
                        Drip Drop home
                    </Link>
                </section>
            </main>
        );
    }

    const website = company.website || company.websiteURL;
    const websiteHref = safeExternalHref(website);
    const phone = company.phone || company.phoneNumber;
    const requestPath = `/request-service/${company.id || companyId}`;
    const services = getCompanyServiceLabels(company.services);
    const serviceAreas = Array.isArray(company.serviceAreas) ? company.serviceAreas : [];
    const zipCodes = Array.isArray(company.serviceZipCodes) ? company.serviceZipCodes : [];
    const hasServiceArea = company.region || serviceAreas.length > 0 || zipCodes.length > 0;

    return (
        <div className="public-company-profile">
            <header className="public-company-nav">
                <nav className="public-company-shell flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2" aria-label="Public profile navigation">
                    <Link to="/" className="workspace-wordmark inline-flex items-center text-lg font-bold">Drip Drop</Link>
                    <div className="public-company-actions flex flex-wrap items-center gap-2">
                        <Link to="/companies" className={workspaceButtonClass({ tone: 'slate' })}>Companies</Link>
                        <button type="button" onClick={copyProfileLink} className={workspaceButtonClass({ tone: 'slate' })}>
                            <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
                            Copy profile
                        </button>
                    </div>
                </nav>
            </header>

            <main className="public-company-shell space-y-4 py-5 sm:py-7">
                <CompanyProfileHeader company={company} />
                <div className="public-company-actions flex flex-wrap gap-2">
                    <Link to={requestPath} className={workspaceButtonClass({ className: 'public-company-primary' })}>
                        Request service
                        <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
                    </Link>
                    {websiteHref && (
                        <a href={websiteHref} target="_blank" rel="noopener noreferrer" className={workspaceButtonClass({ className: 'public-company-website' })}>
                            <GlobeAltIcon className="h-4 w-4" aria-hidden="true" />
                            Visit website
                        </a>
                    )}
                    <button type="button" onClick={copyRequestLink} className={workspaceButtonClass({ tone: 'slate' })}>
                        <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
                        Copy request link
                    </button>
                </div>

                {company.bio && (
                    <ProfilePanel id="public-company-about" title="About" icon={InformationCircleIcon}>
                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{company.bio}</p>
                    </ProfilePanel>
                )}

                <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]">
                    <div className="min-w-0 space-y-4">
                        <ProfilePanel id="public-company-services" title="Services" icon={ClipboardDocumentListIcon}>
                            {services.length > 0 ? (
                                <ul className="public-company-services">
                                    {services.map((service) => (
                                        <li key={service} className="public-company-item flex items-start gap-2 px-3 py-2.5 text-sm">
                                            <CheckCircleIcon className="mt-0.5 h-4 w-4 flex-none text-[var(--workspace-blue-text)]" aria-hidden="true" />
                                            {service}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="text-sm">No services listed.</p>
                            )}
                        </ProfilePanel>

                        <ProfilePanel id="public-company-area" title="Service Area" icon={MapPinIcon}>
                            {hasServiceArea ? (
                                <div className="space-y-3 text-sm">
                                    {company.region && <p className="break-words font-semibold text-[var(--color-text)]">{company.region}</p>}
                                    {serviceAreas.length > 0 && (
                                        <ul className="flex flex-wrap gap-2" aria-label="Service areas">
                                            {serviceAreas.map((area, index) => (
                                                <li key={`${area}-${index}`} className="public-company-item px-3 py-1.5">{area}</li>
                                            ))}
                                        </ul>
                                    )}
                                    {zipCodes.length > 0 && (
                                        <dl className="space-y-1">
                                            <dt className="text-xs font-semibold">ZIP Codes</dt>
                                            <dd className="break-words text-[var(--color-text)]">{zipCodes.join(', ')}</dd>
                                        </dl>
                                    )}
                                </div>
                            ) : (
                                <p className="text-sm">No service areas or ZIP codes listed.</p>
                            )}
                        </ProfilePanel>
                    </div>

                    <div className="min-w-0 space-y-4">
                        {(phone || company.email || website) && (
                            <ProfilePanel id="public-company-contact" title="Contact" icon={ChatBubbleLeftRightIcon}>
                                <div className="space-y-2">
                                    <InfoLink icon={PhoneIcon} label="Phone" value={phone} href={phone ? `tel:${phone}` : ''} />
                                    <InfoLink icon={EnvelopeIcon} label="Email" value={company.email} href={company.email ? `mailto:${company.email}` : ''} />
                                    <InfoLink icon={GlobeAltIcon} label="Website" value={website} href={websiteHref} />
                                </div>
                            </ProfilePanel>
                        )}
                        <ProfilePanel id="public-company-requests" title="Service Requests" icon={InformationCircleIcon}>
                            <p className="text-sm leading-relaxed">
                                You can request service without an account. After you submit, Drip Drop emails you a link to connect your request.
                            </p>
                        </ProfilePanel>
                    </div>
                </div>
            </main>
        </div>
    );
}
