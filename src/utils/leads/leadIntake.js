import { doc } from 'firebase/firestore';

export const leadIntakeSettingsRef = (db, companyId) => doc(db, 'companies', companyId, 'settings', 'leadIntake');

export const normalizeIntakeQuestions = (questions) => (
    Array.isArray(questions) ? questions.filter((question) => typeof question === 'string').map((question) => question.trim()).filter(Boolean) : []
);

export const blankIntakeAnswers = (questions) => questions.map((question) => ({ question, answer: '' }));

export const emptyPrivateNotes = { notes: '', intakeAnswers: null };

export function readPrivateNotes(data) {
    const answers = Array.isArray(data?.intakeAnswers) ? data.intakeAnswers : [];
    const intakeAnswers = answers.filter((item) => typeof item?.question === 'string' && item.question.trim())
        .map(({ question, answer }) => ({ question, answer: typeof answer === 'string' ? answer : '' }));

    return {
        notes: typeof data?.notes === 'string' ? data.notes : '',
        intakeAnswers: intakeAnswers.length ? intakeAnswers : null,
    };
}

export function privateNotesChanges(saved, draft) {
    const changes = {};
    if (draft.notes !== saved.notes) changes.notes = draft.notes;

    const previous = saved.intakeAnswers;
    const next = draft.intakeAnswers;
    if (next && (next.length !== previous?.length || next.some(({ question, answer }, index) => (
        question !== previous[index].question || answer !== previous[index].answer
    )))) {
        changes.intakeAnswers = next;
    }

    return changes;
}
