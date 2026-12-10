import React from 'react';
import { Link } from 'react-router-dom';

export const verificationPrimaryAction = 'inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50';
export const verificationSecondaryAction = 'inline-flex min-h-[44px] w-full items-center justify-center rounded-md border border-gray-300 px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50';

export default function EmailVerificationLayout({ title, icon: Icon, tone = 'blue', children }) {
  const iconStyle = tone === 'success' ? 'bg-emerald-50 text-emerald-700' : tone === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-blue-50 text-blue-700';

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="px-4 py-6 sm:px-6 lg:px-8">
        <Link to="/" className="text-2xl font-bold text-blue-600 hover:text-blue-700">Drip Drop</Link>
      </header>
      <main className="flex justify-center px-4 py-8 sm:px-6 sm:py-12">
        <section aria-labelledby="email-verification-title" className="w-full max-w-md space-y-5 rounded-2xl bg-white p-6 text-center shadow-lg sm:p-8">
          <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${iconStyle}`}>
            <Icon aria-hidden="true" className="h-6 w-6" />
          </div>
          <h1 id="email-verification-title" className="text-2xl font-bold text-gray-900 sm:text-3xl">{title}</h1>
          {children}
        </section>
      </main>
    </div>
  );
}
