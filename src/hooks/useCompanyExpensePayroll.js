import { useEffect, useState } from 'react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../utils/config';
import { expenseMonthEnd } from '../utils/dashboardExpenses';

const openPayrollStatuses = ['pending', 'calculated', 'needsReview', 'approved', 'adjusted'];

export const readExpenseCompanyRecords = (companyId, name) => getDocs(collection(db, 'companies', companyId, name))
    .then(({ docs }) => docs.map((item) => ({ ...item.data(), id: item.id })));

export const readExpenseShoppingItems = async (companyId) => {
    const [legacy, current] = await Promise.all([
        readExpenseCompanyRecords(companyId, 'shoppingListItems'),
        readExpenseCompanyRecords(companyId, 'shoppingList'),
    ]);
    return [...new Map([...legacy, ...current].map((item) => [item.id, item])).values()];
};

export default function useCompanyExpensePayroll({ companyId, userId, enabled, canPlanLabor, canViewBodiesOfWater }) {
    const [payrollSnapshot, setPayrollSnapshot] = useState(null);
    const [rateSnapshot, setRateSnapshot] = useState(null);
    const loadPayroll = Boolean(companyId && userId && enabled);
    const payrollKey = loadPayroll ? `${companyId}/${userId}` : '';
    const rateKey = loadPayroll && canPlanLabor ? `${payrollKey}/${canViewBodiesOfWater}` : '';
    const payrollLines = payrollKey && payrollSnapshot?.key === payrollKey ? payrollSnapshot.rows : null;
    const rateInputs = rateKey && rateSnapshot?.key === rateKey ? rateSnapshot.inputs : null;
    const payrollLoading = Boolean((payrollKey && payrollSnapshot?.key !== payrollKey) || (rateKey && rateSnapshot?.key !== rateKey));

    useEffect(() => {
        if (!payrollKey) {
            setPayrollSnapshot(null);
            return undefined;
        }
        let current = true;
        const today = new Date();
        const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
        const chartStart = new Date(today.getFullYear(), today.getMonth() - 5, 1);
        const nextMonth = expenseMonthEnd(today);
        const lines = collection(db, 'companies', companyId, 'technicianPayLineItems');
        Promise.all([
            getDocs(query(lines, where('calculationStatus', 'in', openPayrollStatuses))),
            getDocs(query(lines, where('completedDate', '>=', chartStart), where('completedDate', '<', nextMonth))),
            getDocs(query(lines, where('paidAt', '>=', monthStart), where('paidAt', '<', nextMonth))),
        ]).then((snapshots) => {
            if (!current) return;
            const uniqueLines = new Map(snapshots.flatMap(({ docs }) => docs.map((item) => [item.id, { ...item.data(), id: item.id }])));
            setPayrollSnapshot({ key: payrollKey, rows: [...uniqueLines.values()] });
        }).catch(() => { if (current) setPayrollSnapshot({ key: payrollKey, rows: null }); });
        return () => { current = false; };
    }, [payrollKey, companyId]);

    useEffect(() => {
        if (!rateKey) {
            setRateSnapshot(null);
            return undefined;
        }
        let current = true;
        const root = ['companies', companyId];
        const records = (name) => getDocs(collection(db, ...root, name))
            .then(({ docs }) => docs.map((item) => ({ ...item.data(), id: item.id })));
        Promise.all([
            getDoc(doc(db, ...root, 'paySettings', 'main')).then((snapshot) => snapshot.data()),
            records('companyPayTypes'),
            records('technicianRates'),
            canViewBodiesOfWater ? records('bodiesOfWater').catch(() => undefined) : undefined,
        ]).then(([settings, workTypes, rates, bodiesOfWater]) => {
            if (current) setRateSnapshot({ key: rateKey, inputs: { companyId, settings, workTypes, rates, bodiesOfWater } });
        }).catch(() => { if (current) setRateSnapshot({ key: rateKey, inputs: null }); });
        return () => { current = false; };
    }, [canViewBodiesOfWater, rateKey, companyId]);

    return { payrollLines, rateInputs, payrollLoading };
}
