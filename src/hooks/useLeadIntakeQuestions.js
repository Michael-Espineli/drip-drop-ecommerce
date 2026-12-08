import { useEffect, useState } from 'react';
import { getDoc } from 'firebase/firestore';
import { leadIntakeSettingsRef, normalizeIntakeQuestions } from '../utils/leads/leadIntake';

const pending = { questions: [], loading: true, error: null };

export default function useLeadIntakeQuestions(db, companyId) {
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!companyId) return undefined;

        let active = true;
        getDoc(leadIntakeSettingsRef(db, companyId)).then((snapshot) => {
            if (!active) return;
            setResult({ companyId, questions: normalizeIntakeQuestions(snapshot.data()?.questions), loading: false, error: null });
        }).catch((error) => {
            if (active) setResult({ companyId, questions: [], loading: false, error });
        });

        return () => { active = false; };
    }, [db, companyId]);

    return result && result.companyId === companyId ? result : pending;
}
