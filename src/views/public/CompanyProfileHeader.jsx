import React, { useState } from 'react';
import { BuildingStorefrontIcon, CheckBadgeIcon } from '@heroicons/react/24/outline';
import '../../components/workspace/Workspace.css';
import './CompanyPublicProfile.css';

export default function CompanyProfileHeader({ company, heading: Heading = 'h1' }) {
    const [failedLogo, setFailedLogo] = useState('');
    const [failedCover, setFailedCover] = useState('');
    const logo = company.logoUrl || company.photoUrl;
    const cover = company.publicHeaderImageUrl || company.headerImageUrl || company.coverPhotoUrl || company.coverImageUrl;

    return (
        <header className="workspace-header public-company-header">
            <div className="workspace-header-identity">
                <div className="public-company-mark" aria-hidden="true">
                    {logo && logo !== failedLogo ? (
                        <img src={logo} alt="" onError={() => setFailedLogo(logo)} />
                    ) : (
                        <BuildingStorefrontIcon />
                    )}
                </div>
                <div className="min-w-0">
                    <p className="workspace-header-eyebrow">
                        {company.verified && <CheckBadgeIcon className="h-4 w-4" aria-hidden="true" />}
                        {company.verified ? 'Verified company' : 'Company profile'}
                    </p>
                    <Heading className="workspace-header-title">{company.name || 'Pool service company'}</Heading>
                </div>
            </div>
            {cover && cover !== failedCover && (
                <img
                    className="public-company-cover"
                    src={cover}
                    alt=""
                    onError={() => setFailedCover(cover)}
                />
            )}
        </header>
    );
}
