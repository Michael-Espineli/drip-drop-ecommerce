import React, { useState } from 'react';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

const fieldClass = 'w-full rounded-md border border-amber-300 bg-white text-slate-900 shadow-sm focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-100';

export default function LeadPrivateNotesFields({
    id, notes, intakeAnswers, onNotesChange, onIntakeAnswersChange, onAddQuestions,
    readOnly = false, disabled = false, autoFocus = false, required = false,
}) {
    const [focusFirstAnswer, setFocusFirstAnswer] = useState(false);

    return (
        <>
            {onAddQuestions && (
                <button
                    type="button"
                    onClick={() => {
                        setFocusFirstAnswer(true);
                        onAddQuestions();
                    }}
                    disabled={disabled}
                    className={workspaceButtonClass({ tone: 'amber', className: 'mb-4 self-start' })}
                >
                    Add Intake Questions
                </button>
            )}
            {intakeAnswers?.length > 0 && (
                <fieldset className="mb-4 min-w-0 space-y-3" disabled={disabled}>
                    <legend className="mb-2 text-sm font-semibold text-slate-900">Intake Questions</legend>
                    {intakeAnswers.map(({ question, answer }, index) => {
                        const answerId = `${id}-answer-${index}`;
                        return (
                            <div key={answerId}>
                                <label htmlFor={answerId} className="mb-1 block break-words text-sm font-medium text-slate-700">{question}</label>
                                <textarea
                                    id={answerId}
                                    value={answer}
                                    rows={2}
                                    className={`${fieldClass} resize-y px-3 py-2 text-sm`}
                                    readOnly={readOnly}
                                    autoFocus={focusFirstAnswer && index === 0}
                                    onChange={(event) => {
                                        const value = event.target.value;
                                        onIntakeAnswersChange(intakeAnswers.map((item, position) => position === index ? { ...item, answer: value } : item));
                                    }}
                                />
                            </div>
                        );
                    })}
                </fieldset>
            )}
            {intakeAnswers?.length > 0 && <label htmlFor={id} className="mb-1 text-sm font-medium text-slate-700">Additional Notes</label>}
            <textarea
                id={id}
                value={notes}
                rows={intakeAnswers?.length ? 6 : 24}
                className={`${fieldClass} flex-1 px-4 py-3 text-base leading-7 ${intakeAnswers?.length ? 'min-h-32 resize-y' : 'min-h-[28rem] resize-none xl:min-h-0'}`}
                placeholder="Add internal lead notes for your team."
                readOnly={readOnly}
                disabled={disabled}
                required={required}
                onChange={(event) => onNotesChange(event.target.value)}
                autoFocus={autoFocus}
            />
        </>
    );
}
