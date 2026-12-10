import React, { useContext, useEffect, useMemo, useState} from "react";
import publicRoutes from './routes/routes/publicRoutes';
import { getRoutes } from "./routes";
import Router from "./routes/Router"
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { useLocation } from "react-router-dom";
import { Context } from "./context/AuthContext";
import AppErrorBoundary from "./components/AppErrorBoundary";
import AppErrorReporter from "./components/AppErrorReporter";
import AppDialogProvider from "./components/AppDialogProvider";
import { firebaseEnvironment } from "./firebase";
import { POOL_HISTORY_PATH } from './utils/poolHistoryShare';
import { EMAIL_VERIFICATION_PATH } from './utils/verificationNavigation';

// export default function App() {

//   const allRoutes = [...publicRoutes, ...getRoutes()];

//   return (
//         <Router allRoutes={allRoutes}/>
//   );
// }
const showDevelopmentAppBanner = firebaseEnvironment === 'development';

const DevelopmentAppBanner = () => {
  if (!showDevelopmentAppBanner) {
    return null;
  }

  return (
    <div className="development-app-banner" role="status">
      DEVELOPMENT APP
    </div>
  );
};

const AppShell = () => {

  const [allRoutes,setAllRoutes] = useState([...publicRoutes]);
  const { resolvedTheme } = useTheme();
  const {
    user,
    accountType,
    recentlySelectedCompany,
    recentlySelectedCompanyName,
  } = useContext(Context);
  const location = useLocation();

  useEffect(() => {
    const routes = getRoutes()
    setAllRoutes([...publicRoutes,routes])

  },[])

  const errorContext = useMemo(() => {
    const companyId = recentlySelectedCompany?.id || recentlySelectedCompany || '';
    const pathname = location.pathname || '';
    const normalizedPath = pathname.replace(/\/+$/, '').toLowerCase();
    const privateLinkPath = [POOL_HISTORY_PATH, EMAIL_VERIFICATION_PATH].includes(normalizedPath) ? normalizedPath : '';
    const appLocation = `${pathname}${location.search || ''}${location.hash || ''}`;

    return {
      userId: user?.uid || '',
      userEmail: user?.email || '',
      accountType: accountType || '',
      companyId,
      companyName: recentlySelectedCompanyName || '',
      pathname,
      location: privateLinkPath || (typeof window === 'undefined' ? appLocation : window.location.href),
    };
  }, [
    accountType,
    location.hash,
    location.pathname,
    location.search,
    recentlySelectedCompany,
    recentlySelectedCompanyName,
    user?.email,
    user?.uid,
  ]);

  return (
        // <RouterProvider router={allRoutes}/>
        <div className={`dark-theme app-theme-root theme-${resolvedTheme}${showDevelopmentAppBanner ? ' has-development-banner' : ''}`}>
          <DevelopmentAppBanner />
          <AppErrorReporter context={errorContext} />
          <AppErrorBoundary context={errorContext}>
            <Router allRoutes={allRoutes}/>
          </AppErrorBoundary>
        </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppDialogProvider>
        <AppShell />
      </AppDialogProvider>
    </ThemeProvider>
  );
}
