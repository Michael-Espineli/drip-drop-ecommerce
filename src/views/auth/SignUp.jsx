import React, { useContext, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createUserWithEmailAndPassword, getAuth } from 'firebase/auth';
import { doc, runTransaction } from 'firebase/firestore';
import { Context } from '../../context/AuthContext';
import useFeatureFlagDocument from '../../hooks/useFeatureFlagDocument';
import { db } from '../../utils/config';
import { APP_LIVE_FEATURE_FLAG_ID } from '../../utils/models/FeatureFlag';
import { userFacingErrorMessage } from '../../utils/permissionErrors';
import AppLaunchCountdown from '../components/AppLaunchCountdown';

const inputClass = 'mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-slate-900 shadow-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-200';
const signupPaths = [
    { id: 'company', title: 'Set up a company', description: 'Enter your company details after creating your login.' },
    { id: 'account', title: 'Create an account only', description: 'Go to the Tech Hub. You can create or join a company later.' },
];

function SignUpField({ label, name, ...props }) {
    return (
        <label className="block min-w-0 text-sm font-medium text-slate-700">
            {label}
            <input name={name} className={inputClass} required {...props} />
        </label>
    );
}

export default function SignUp() {
    const { user, accountType } = useContext(Context);
    const { loaded, enabled, releaseDate } = useFeatureFlagDocument(APP_LIVE_FEATURE_FLAG_ID);
    const navigate = useNavigate();
    const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '', confirmPassword: '' });
    const [signupPath, setSignupPath] = useState('company');
    const [saving, setSaving] = useState(false);
    const [accountCreated, setAccountCreated] = useState(false);
    const [error, setError] = useState('');
    const submitting = useRef(false);
    const auth = getAuth();
    const signedInAccount = auth.currentUser || user;

    useEffect(() => {
        if (!user || !accountType || saving) return;
        if (accountType === 'Company') {
            const destination = accountCreated && signupPath === 'company'
                ? '/company/create-new'
                : '/company/dashboard';
            navigate(destination, { replace: true });
        } else if (accountType === 'Client') {
            navigate('/client/dashboard', { replace: true });
        } else if (accountType === 'Admin') {
            navigate('/admin/dashboard', { replace: true });
        }
    }, [accountCreated, accountType, navigate, saving, signupPath, user]);

    const handleChange = ({ target: { name, value } }) => {
        setForm((previous) => ({ ...previous, [name]: value }));
    };

    const handleSignUp = async (event) => {
        event.preventDefault();
        if (submitting.current || accountCreated || !loaded || !enabled) return;

        const firstName = form.firstName.trim();
        const lastName = form.lastName.trim();
        const email = form.email.trim();
        if (!firstName || !lastName) {
            setError('Enter your first and last name.');
            return;
        }
        if (!auth.currentUser) {
            if (form.password.length < 8) {
                setError('Your password must be at least 8 characters.');
                return;
            }
            if (form.password !== form.confirmPassword) {
                setError('Your passwords must match.');
                return;
            }
        }

        submitting.current = true;
        setSaving(true);
        setError('');
        let account = auth.currentUser;
        try {
            if (!account) {
                account = (await createUserWithEmailAndPassword(auth, email, form.password)).user;
            }

            const profileRef = doc(db, 'users', account.uid);
            const created = await runTransaction(db, async (transaction) => {
                if ((await transaction.get(profileRef)).exists()) return false;

                transaction.set(profileRef, {
                    id: account.uid,
                    accountType: 'Company',
                    dateCreated: new Date(),
                    firstName,
                    lastName,
                    email: account.email || email,
                    recentlySelectedCompany: '',
                    photoUrl: '',
                    stripeId: '',
                    stripeCustomerId: '',
                    exp: 0,
                    bio: '',
                });
                return true;
            });
            setAccountCreated(created);
        } catch (err) {
            const messages = {
                'auth/email-already-in-use': 'An account already uses this email. Sign in to continue.',
                'auth/invalid-email': 'Enter a valid email address.',
                'auth/weak-password': 'Choose a password with at least 8 characters.',
            };
            setError(userFacingErrorMessage(err, messages[err.code] || (
                account ? 'Your sign-in was saved. Try again to finish setting up your account.' : 'Could not create your account. Please try again.'
            )));
        } finally {
            setSaving(false);
            submitting.current = false;
        }
    };

    return (
        <div className="min-h-screen bg-slate-50">
            <header className="px-4 py-6 sm:px-6 lg:px-8">
                <Link to="/" className="text-2xl font-bold text-blue-700 hover:text-blue-800">Drip Drop</Link>
            </header>
            <main className="mx-auto max-w-xl px-4 pb-12 pt-5 sm:px-6">
                {loaded && enabled ? (
                    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
                        <h1 className="text-2xl font-semibold text-slate-950">{signedInAccount && !accountType ? 'Finish setting up your account' : 'Create your Drip Drop account'}</h1>
                        <form onSubmit={handleSignUp} className="mt-6">
                            <fieldset disabled={saving || accountCreated} className="min-w-0 space-y-4">
                                <div role="radiogroup" aria-labelledby="signup-path-label" className="space-y-2">
                                    <p id="signup-path-label" className="text-sm font-semibold text-slate-900">How do you want to get started?</p>
                                    {signupPaths.map(({ id, title, description }) => (
                                        <label key={id} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${signupPath === id ? 'border-blue-500 bg-blue-50' : 'border-slate-200'}`}>
                                            <input type="radio" name="signupPath" value={id} checked={signupPath === id} onChange={() => setSignupPath(id)} className="mt-0.5 h-4 w-4 accent-blue-700" />
                                            <span>
                                                <span className="block text-sm font-semibold text-slate-950">{title}</span>
                                                <span className="block text-sm text-slate-600">{description}</span>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <SignUpField label="First name" name="firstName" value={form.firstName} onChange={handleChange} autoComplete="given-name" />
                                    <SignUpField label="Last name" name="lastName" value={form.lastName} onChange={handleChange} autoComplete="family-name" />
                                </div>
                                <SignUpField label="Email address" name="email" type="email" value={signedInAccount?.email || form.email} onChange={handleChange} autoComplete="email" readOnly={Boolean(signedInAccount)} />
                                {!signedInAccount && (
                                    <>
                                        <SignUpField label="Password (at least 8 characters)" name="password" type="password" value={form.password} onChange={handleChange} autoComplete="new-password" />
                                        <SignUpField label="Confirm password" name="confirmPassword" type="password" value={form.confirmPassword} onChange={handleChange} autoComplete="new-password" />
                                    </>
                                )}
                                {error && <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
                                <button type="submit" className="w-full rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60" aria-live="polite">
                                    {accountCreated ? (signupPath === 'company' ? 'Opening company setup…' : 'Opening Tech Hub…') : saving ? 'Saving your account…' : signedInAccount ? 'Finish account setup' : 'Create account'}
                                </button>
                            </fieldset>
                        </form>
                        <div className="mt-6 space-y-2 border-t border-slate-200 pt-4 text-center text-sm text-slate-600">
                            <p>Already have an account? <Link to="/signIn" className="font-semibold text-blue-700 hover:underline">Sign in</Link></p>
                            <p>Joining an existing company? <Link to="/reedemInviteCode" className="font-semibold text-blue-700 hover:underline">Redeem an invite</Link></p>
                        </div>
                    </div>
                ) : (
                    <>
                        <AppLaunchCountdown
                            loading={!loaded}
                            releaseDate={releaseDate}
                            title="Drip Drop signup opens soon"
                            body="You can sign in to an existing account or redeem a company invite."
                        />
                        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                            <Link to="/signIn" className="inline-flex flex-1 justify-center rounded-md bg-blue-700 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-800">Sign in</Link>
                            <Link to="/reedemInviteCode" className="inline-flex flex-1 justify-center rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">Redeem an invite</Link>
                        </div>
                    </>
                )}
            </main>
        </div>
    );
}
