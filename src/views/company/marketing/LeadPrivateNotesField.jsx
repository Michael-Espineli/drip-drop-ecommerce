import React, { useRef } from 'react';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

export default function LeadPrivateNotesField({
    id, value, onChange, templateQuestions = [],
    readOnly = false, disabled = false, autoFocus = false, required = false,
}) {
    const fieldRef = useRef(null);
    const canInsertTemplate = !readOnly && templateQuestions.length > 0
        && !templateQuestions.some((question) => value.includes(question));

    return (
        <>
            {canInsertTemplate && (
                <button
                    type="button"
                    onClick={() => {
                        fieldRef.current.focus();
                        onChange([templateQuestions.join('\n'), value].filter(Boolean).join('\n\n'));
                    }}
                    disabled={disabled}
                    className={workspaceButtonClass({ tone: 'amber', className: 'mb-4 self-start' })}
                >
                    Add Intake Questions
                </button>
            )}
            <textarea
                ref={fieldRef}
                id={id}
                value={value}
                rows={24}
                className="min-h-[28rem] w-full flex-1 resize-y rounded-md border border-amber-300 bg-white px-4 py-3 text-base leading-7 text-slate-900 shadow-sm focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-100 xl:min-h-0"
                placeholder="Add internal lead notes for your team."
                readOnly={readOnly}
                disabled={disabled}
                required={required}
                onChange={(event) => onChange(event.target.value)}
                autoFocus={autoFocus}
            />
        </>
    );
}
