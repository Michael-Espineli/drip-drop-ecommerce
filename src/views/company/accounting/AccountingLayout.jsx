import { useContext, useEffect } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  FaBook, FaBuildingColumns, FaCheck, FaClipboardCheck, FaFileInvoiceDollar,
  FaLandmark, FaLink, FaMoneyBillTransfer, FaMoon, FaReceipt, FaScaleBalanced, FaSun,
} from 'react-icons/fa6';
import { Context } from '../../../context/AuthContext';
import { useTheme } from '../../../context/ThemeContext';
import { ACCOUNTING_MODE_FEATURE_FLAG_ID } from '../../../utils/models/FeatureFlag';

const accountingPath = '/company/accounting';
export const quickBooksPath = `${accountingPath}/quickbooks`;

const sections = [
  ['overview', FaLandmark, 'Overview'],
  ['reconciliation', FaClipboardCheck, 'Reconciliation'],
  ['receivables', FaFileInvoiceDollar, 'AR Aging'],
  ['expenses', FaReceipt, 'AP & Expenses'],
  ['payouts', FaMoneyBillTransfer, 'Stripe'],
  ['tax', FaScaleBalanced, 'Tax'],
  ['documents', FaBuildingColumns, 'Documents'],
  ['close', FaCheck, 'Close'],
  ['notes', FaBook, 'Notes'],
];
const navLink = 'flex shrink-0 items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold text-emerald-50/80 hover:bg-white/10 hover:text-white';

export default function AccountingLayout({ children, quickBooks = false, showQuickBooks = false }) {
  const { recentlySelectedCompanyName, isFeatureEnabled, hasCompanyPermission } = useContext(Context);
  const { isDarkMode, toggleTheme } = useTheme();
  const { hash } = useLocation();
  const showFinance = !quickBooks || (isFeatureEnabled?.('feature_flag_004') &&
    isFeatureEnabled?.(ACCOUNTING_MODE_FEATURE_FLAG_ID) && hasCompanyPermission?.('400'));

  useEffect(() => {
    if (quickBooks || !sections.some(([id]) => hash === `#${id}`)) return;
    const scroll = requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView?.());
    return () => cancelAnimationFrame(scroll);
  }, [hash, quickBooks]);

  const navigation = <>
    {showFinance && sections.map(([id, Icon, label]) => {
      const content = <><Icon aria-hidden="true" className="h-4 w-4" />{label}</>;
      return quickBooks
        ? <Link key={id} to={`${accountingPath}#${id}`} className={navLink}>{content}</Link>
        : <a key={id} href={`#${id}`} className={navLink}>{content}</a>;
    })}
    {(quickBooks || showQuickBooks) && <NavLink to={quickBooksPath} end
      className={({ isActive }) => `${navLink}${isActive ? ' bg-white/15 text-white' : ''}`}>
      <FaLink aria-hidden="true" className="h-4 w-4" />QuickBooks
    </NavLink>}
  </>;

  return (
    <div className="theme-page min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col bg-[#083528] text-white lg:flex">
        <div className="border-b border-white/10 px-4 py-4">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-200">Accounting Mode</p>
          <p className="mt-1 truncate text-xl font-bold">{recentlySelectedCompanyName || 'Company Finance'}</p>
        </div>
        <nav aria-label="Accounting sidebar" className="flex-1 space-y-1 overflow-y-auto px-2 py-3">{navigation}</nav>
        {showFinance && <div className="border-t border-white/10 p-3">
          <Link to="/company/sales" className="flex items-center justify-center gap-2 rounded-md bg-white px-3 py-2 text-sm font-bold text-emerald-900 hover:bg-emerald-50">
            <FaFileInvoiceDollar aria-hidden="true" className="h-4 w-4" />Sales Billing
          </Link>
        </div>}
      </aside>
      <div className="min-w-0 lg:pl-64">
        <header className="sticky top-0 z-30 border-b border-slate-800/20 bg-[#0b4938] px-4 py-3 text-white">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="truncate text-lg font-bold">{quickBooks ? 'QuickBooks' : 'Finance Review'}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={toggleTheme}
                className="flex h-10 w-10 items-center justify-center rounded-md border border-white/15 bg-white/10 hover:bg-white/20"
                aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}>
                {isDarkMode ? <FaSun aria-hidden="true" className="h-4 w-4" /> : <FaMoon aria-hidden="true" className="h-4 w-4" />}
              </button>
              <Link to="/company/dashboard" className="rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/20">
                Return to Company View
              </Link>
              {showFinance && <Link to="/company/sales/invoices" className="rounded-md bg-white px-3 py-2 text-sm font-bold text-emerald-900 hover:bg-emerald-50">
                Invoices
              </Link>}
            </div>
          </div>
          <nav aria-label="Accounting tabs" className="mt-3 flex gap-2 overflow-x-auto pb-1 lg:hidden">{navigation}</nav>
        </header>
        {children}
      </div>
    </div>
  );
}
