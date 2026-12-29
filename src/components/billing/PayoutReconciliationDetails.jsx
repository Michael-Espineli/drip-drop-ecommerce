import React,{useState} from 'react';
import {collection,documentId,getDocs,limit,orderBy,query,startAfter,where} from 'firebase/firestore';
import { Link } from 'react-router-dom';
import {db} from '../../utils/config';

const balancePageSize = 100;
const feeLabels = { stripe_fee: 'Stripe processing', application_fee: 'Platform fee', payment_method_passthrough_fee: 'Payment method fee', tax: 'Tax' };
const transactionLabels = { charge: 'Payment', payment: 'Payment', payment_refund: 'Refund', refund: 'Refund' };

export function formatStripeAmount(amount, currency) {
  if (!Number.isSafeInteger(amount) || !/^[a-z]{3}$/i.test(currency || '')) return '—';
  const code = currency.toUpperCase();
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency: code, currencyDisplay: 'code' });
  const digits = ['ISK', 'UGX'].includes(code) ? 2 : format.resolvedOptions().maximumFractionDigits;
  return format.format(amount / (10 ** digits));
}

const cell=value=>{
  const text=typeof value==='number'?String(value):String(value??'').replace(/^[=+@\-\t\r]/,"'$&");
  return `"${text.replace(/"/g,'""')}"`;
};
export const payoutTransactionsCsv=rows=>[['Transaction','Type','Source','Currency','Gross cents','Fee cents','Net cents','Match','Invoice IDs'],...rows.map(row=>[row.id,row.type,row.stripeSourceId,row.currency,row.grossAmountCents,row.feeAmountCents,row.netAmountCents,row.reconciliationStatus,(row.matchedInvoiceIds||[]).join(' ')])].map(row=>row.map(cell).join(',')).join('\r\n');
export default function PayoutReconciliationDetails({payout,companyId}){
  const [rows,setRows]=useState([]),[opened,setOpened]=useState(false),[busy,setBusy]=useState(false),[hasMore,setHasMore]=useState(false),[error,setError]=useState('');
  async function fetchPage(cursor) {
    const snapshot = await getDocs(query(collection(db, 'companies', companyId, 'stripeBalanceTransactions'),
      where('stripePayoutId', '==', payout.stripePayoutId || payout.id), orderBy(documentId()),
      ...(cursor ? [startAfter(cursor)] : []), limit(balancePageSize + 1)));
    const page = snapshot.docs.slice(0, balancePageSize);
    return { rows: page.map(doc => ({ ...doc.data(), id: doc.id })), next: snapshot.size > balancePageSize ? page.at(-1).id : null };
  }
  const load=async()=>{
    setBusy(true);setError('');
    try{const page=await fetchPage(opened?rows.at(-1)?.id:null);setRows(current=>opened?[...current,...page.rows]:page.rows);setOpened(true);setHasMore(Boolean(page.next));}
    catch(err){setError(err.message||'Could not load payout transactions.');}finally{setBusy(false);}
  };
  const exportCsv=async()=>{
    setBusy(true);setError('');
    try{let cursor=null,all=[];do{const page=await fetchPage(cursor);all.push(...page.rows);cursor=page.next;}while(cursor);
      const url=URL.createObjectURL(new Blob([payoutTransactionsCsv(all)],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download=`payout-${String(payout.id).replace(/[^a-zA-Z0-9_-]/g,'')}.csv`;link.click();URL.revokeObjectURL(url);
    }catch(err){setError(err.message||'Could not export payout transactions.');}finally{setBusy(false);}
  };
  return <div className="mt-2 space-y-2 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      {(!opened || hasMore) && <button type="button" disabled={busy} className="min-h-[44px] font-semibold text-emerald-700 underline disabled:opacity-50" onClick={load}>{opened ? 'Load more transactions' : 'Review transactions'}</button>}
      <button type="button" disabled={busy} className="min-h-[44px] font-semibold text-emerald-700 underline disabled:opacity-50" onClick={exportCsv}>Export transactions CSV</button>
      {busy && <p role="status">Loading transactions…</p>}
    </div>
    {opened && rows.length === 0 && <p>No allocated transactions are available. Refresh payouts or review the payout in Stripe.</p>}
    {rows.length > 0 && <div className="overflow-x-auto">
      <table className="w-full text-left" aria-label="Stripe payout transactions">
        <thead><tr className="border-b border-theme bg-surface-soft">
          <th scope="col" className="p-2">Transaction</th><th scope="col" className="p-2 text-right">Gross</th>
          <th scope="col" className="p-2 text-right">Fees</th><th scope="col" className="p-2 text-right">Net</th>
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} className="border-b border-theme align-top">
          <td className="p-2">
            <p className="font-semibold">{transactionLabels[row.type] || row.type?.replaceAll('_', ' ') || 'Balance transaction'}</p>
            <p className="break-all text-xs text-theme-muted">{row.stripeSourceId || row.id}</p>
            {row.reconciliationStatus === 'unmatched' && <p className="mt-1">No DripDrop match</p>}
            {(row.matchedInvoiceIds || []).map(id => <Link key={id} to={`/company/sales/invoices/${encodeURIComponent(id)}`}
              className="mr-3 inline-block py-2 font-semibold text-emerald-700 underline">
              {row.matchedInvoices?.find(invoice => invoice.id === id)?.number || 'View invoice'}
            </Link>)}
          </td>
          <td className="whitespace-nowrap p-2 text-right">{formatStripeAmount(row.grossAmountCents, row.currency)}</td>
          <td className="p-2 text-right">
            <p className="whitespace-nowrap">{formatStripeAmount(row.feeAmountCents, row.currency)}</p>
            {row.feeDetails?.length > 0 && <ul className="mt-1 space-y-1 text-xs text-theme-muted">
              {row.feeDetails.map((fee, index) => <li key={index}>
                {feeLabels[fee.type] || fee.description || 'Fee'} <span className="whitespace-nowrap">{formatStripeAmount(fee.amountCents, row.currency)}</span>
              </li>)}
            </ul>}
          </td>
          <td className="whitespace-nowrap p-2 text-right font-semibold">{formatStripeAmount(row.netAmountCents, row.currency)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {error&&<p role="alert" className="text-red-700">{error}</p>}
  </div>;
}
