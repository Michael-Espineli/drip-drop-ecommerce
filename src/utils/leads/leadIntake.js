import { deleteField, doc } from 'firebase/firestore';

export const leadIntakeSettingsRef = (db, companyId) => doc(db, 'companies', companyId, 'settings', 'leadIntake');

export const normalizeIntakeQuestions = (questions) => (
    Array.isArray(questions) ? questions.filter((question) => typeof question === 'string').map((question) => question.trim()).filter(Boolean) : []
);

export function readPrivateNotes(data) {
    const answers = Array.isArray(data?.intakeAnswers) ? data.intakeAnswers : [];
    const intakeText = answers.filter((item) => typeof item?.question === 'string' && item.question.trim())
        .map(({ question, answer }) => typeof answer === 'string' && answer ? `${question} ${answer}` : question)
        .join('\n');
    const notes = typeof data?.notes === 'string' ? data.notes : '';

    return {
        notes: [intakeText, notes].filter(Boolean).join('\n\n'),
        hasLegacyIntakeAnswers: answers.length > 0,
    };
}

export function privateNotesWriteFields(notes, savedNotes) {
    return savedNotes?.hasLegacyIntakeAnswers ? { notes, intakeAnswers: deleteField() } : { notes };
}
