import React from 'react';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { FaChevronDown } from 'react-icons/fa';
import { Link } from 'react-router-dom';

const itemClassName = 'flex min-h-10 w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium data-[focus]:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50';

export default function LeadActionsMenu({ actions, ariaLabel }) {
    if (!actions.length) return null;

    return (
        <Menu>
            <MenuButton aria-label={ariaLabel} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                Actions
                <FaChevronDown className="text-xs" aria-hidden="true" />
            </MenuButton>
            <MenuItems
                anchor={{ to: 'bottom end', gap: 6, padding: 8 }}
                portal
                className="z-40 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-theme bg-surface p-1 shadow-xl focus:outline-none"
            >
                {actions.map(({ label, icon: Icon, to, onClick, disabled, title, destructive }) => {
                    const className = `${itemClassName} ${destructive ? 'text-red-700' : 'text-theme'}`;
                    const content = <>{Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}{label}</>;
                    return (
                        <MenuItem key={label} disabled={disabled}>
                            {to && !disabled ? (
                                <Link to={to} title={title} className={className}>{content}</Link>
                            ) : (
                                <button type="button" onClick={onClick} disabled={disabled} title={title} className={className}>
                                    {content}
                                </button>
                            )}
                        </MenuItem>
                    );
                })}
            </MenuItems>
        </Menu>
    );
}
