import '../components/workspace/Workspace.css';
import '../views/company/dashboard/CompanyBoard.css';
import React, { Suspense, useEffect, useState, useContext } from 'react';
import { matchPath, Outlet, useLocation } from 'react-router-dom';
import Header from './Header';
import Sidebar from './Sidebar';
import ClientSidebar from './ClientSidebar';
import AdminSideBar from './AdminSideBar';
import AdminWorkspaceAccess from './AdminWorkspaceAccess';

import NoCompanySidebar from '../components/NoCompanySidebar';
import Footer from './Footer';
import ClientLayout from './ClientLayout';
import { Context } from '../context/AuthContext';
import { PurchaseActionCountsProvider } from '../context/PurchaseActionCounts';

const companyDashboardPaths = [
    '/company/dashboard',
    '/company/operations-dashboard',
    '/company/route-dashboard',
    '/company/route-day-management',
    '/company/routing',
    '/company/sales',
];

const MainLayout = () => {
    const [showSidebar, setShowSidebar] = useState(false);
    const [isCompanySidebarCollapsed, setIsCompanySidebarCollapsed] = useState(() => (
        window.localStorage.getItem('companySidebarCollapsed') === 'true'
    ));
    const { accountType, recentlySelectedCompany, user } = useContext(Context);
    const location = useLocation();
    const isCompanyDashboard = accountType === 'Company' &&
        companyDashboardPaths.some((path) => matchPath(path, location.pathname));
    const isPurchaseReconciliation = Boolean(matchPath('/company/shopping-purchase-reconciliation', location.pathname));
    const workspaceScope = accountType === 'Company' && recentlySelectedCompany && user?.uid
        ? JSON.stringify([user.uid, recentlySelectedCompany]) : '';
    const [loadedWorkspaceScope, setLoadedWorkspaceScope] = useState('');
    const loadCompanyOverview = !isPurchaseReconciliation ||
        Boolean(workspaceScope && workspaceScope === loadedWorkspaceScope);

    useEffect(() => {
        setLoadedWorkspaceScope((scope) => !isPurchaseReconciliation || scope === workspaceScope ? workspaceScope : '');
    }, [isPurchaseReconciliation, workspaceScope]);

    // Selecting the current page also creates a new location key.
    useEffect(() => {
        setShowSidebar(false);
    }, [location.key]);

    useEffect(() => {
        window.localStorage.setItem('companySidebarCollapsed', String(isCompanySidebarCollapsed));
    }, [isCompanySidebarCollapsed]);

    const renderSidebar = () => {
        if (accountType === 'Admin') {
            return <AdminSideBar showSidebar={showSidebar} setShowSidebar={setShowSidebar} />;
        }
        if (accountType === 'Client') {
            return <ClientSidebar showSidebar={showSidebar} setShowSidebar={setShowSidebar} />;
        }

        if (recentlySelectedCompany) {
            return (
                <Sidebar
                    showSidebar={showSidebar}
                    setShowSidebar={setShowSidebar}
                    isCollapsed={isCompanySidebarCollapsed}
                    loadCompanyOverview={loadCompanyOverview}
                    setIsCollapsed={setIsCompanySidebarCollapsed}
                />
            );
        }
        
        return <NoCompanySidebar showSidebar={showSidebar} setShowSidebar={setShowSidebar} />;
    };

    const isConversationPage =
    location.pathname.startsWith('/companies-chat/detail/') ||
    location.pathname.startsWith('/client/chat/details/');
    const isSpecializedCompanyWorkspace = accountType === 'Company' && (
        location.pathname.startsWith('/company/accounting') || matchPath('/company/developer/*', location.pathname)
    );
    const shellMarginClass = accountType === 'Company' && recentlySelectedCompany && isCompanySidebarCollapsed
        ? "lg:ml-[4.75rem]"
        : "lg:ml-[16.25rem]";
    const page = (
        <Suspense fallback={<p role="status" className="p-6 text-sm text-slate-500">Loading page…</p>}>
            <Outlet />
        </Suspense>
    );

    if (accountType === 'Client') return <ClientLayout />;

    if (isSpecializedCompanyWorkspace) {
        return (
            <div className="theme-shell company-theme min-h-screen w-full">
                {page}
            </div>
        );
    }
    
    const workspace = (
        <div className={`theme-shell w-full ${accountType === 'Admin' ? 'admin-theme' : ''} ${accountType === 'Company' ? 'company-theme' : ''} ${accountType === 'Client' ? 'client-theme' : ''} ${isCompanyDashboard ? 'company-dashboard-shell' : ''}`}>
            <Header
                showSidebar={showSidebar}
                setShowSidebar={setShowSidebar}
                isCompanySidebarCollapsed={isCompanySidebarCollapsed}
                loadCompanyOverview={loadCompanyOverview}
            />
            {renderSidebar()}
            {
                accountType !== 'Admin' ? (
                    <div className={`${shellMarginClass} transition-all`}>
                        {isConversationPage ? (
                            <div className="h-screen flex flex-col">
                                <div className="h-[5.9375rem] flex-shrink-0" />
                                <main className="flex-1 min-h-0">
                                    {page}
                                </main>
                            </div>
                        ) : (
                            <div className="min-h-screen flex flex-col">
                                <main className="app-main-content workspace-screen flex-grow pt-[5.9375rem]">
                                    {page}
                                </main>
                                <Footer workspace={accountType === 'Company'} />
                            </div>
                        )}
                    </div>

                ):(
                    <div className="lg:ml-[16.25rem] admin-theme">
                        <div className="min-h-screen flex flex-col">
                            <main className="flex-grow">
                                {page}
                            </main>
                        </div>
                    </div>
                )
            }
        </div>
    );
    if (accountType === 'Admin') return <AdminWorkspaceAccess key={user?.uid} uid={user?.uid}>{workspace}</AdminWorkspaceAccess>;
    return accountType === 'Company' ? (
        <PurchaseActionCountsProvider loadCompanyOverview={loadCompanyOverview}>
            {workspace}
        </PurchaseActionCountsProvider>
    ) : workspace;
};

export default MainLayout;
