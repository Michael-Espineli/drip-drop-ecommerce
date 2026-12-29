import React from 'react';
import { Link } from 'react-router-dom';
import PublicHeader from '../../layout/PublicHeader';
import Footer from '../../layout/Footer';

export default function TermsOfService() {
    return (
        <div className="bg-gray-50 text-gray-800">
            <header className="fixed top-0 left-0 right-0 z-50 bg-cyan-600 shadow-md">
                <div className="container mx-auto px-4">
                    <PublicHeader />
                </div>
            </header>

            <div className="pt-24">
                {/* Page Header */}
                <header className="bg-white border-b">
                    <div className="container mx-auto px-4 py-16 text-center">
                        <h1 className="text-4xl md:text-5xl font-bold">Terms of Service</h1>
                        <p className="mt-4 text-gray-600">Draft for review</p>
                    </div>
                </header>

                {/* Terms of Service Content */}
                <section className="py-20">
                    <div className="container mx-auto px-4 max-w-4xl">
                        <div className="prose max-w-none">
                            <p>
                                These Terms of Service (“Terms”) govern your use of <strong>Drip Drop Pool App</strong>’s website,
                                mobile apps, and related software (the “Platform”). “Drip Drop,” “we,” and “us” refer to Drip Drop Pool App.
                                By using the Platform, you agree to these Terms. Our <Link to="/privacyPolicy">Privacy Policy</Link>{' '}
                                explains how we handle personal information.
                            </p>

                            <h2>1. Drip Drop and Your Pool Company</h2>
                            <p>
                                Drip Drop provides the software that companies use to manage pool service and that homeowners use to
                                view records, communicate, review agreements, and pay invoices. Your pool company provides the pool
                                service and is responsible for its work, pricing, scheduling, and service commitments. The agreement
                                between you and your pool company governs that work, including any service cancellation terms or warranties.
                            </p>

                            <h2>2. Eligibility, Accounts, and Company Access</h2>
                            <p>
                                You must be at least 18 years old to use the Platform. Keep your account information accurate and
                                current, protect your credentials, and tell us if you suspect unauthorized use. Use the Platform in
                                accordance with applicable law.
                            </p>
                            <p>
                                If you act for a company, you must have its authority for the actions you take, including accepting
                                these Terms on its behalf, inviting staff, submitting customer records, setting up billing, or approving
                                agreements. Companies are responsible for granting appropriate access and removing it when someone leaves
                                or no longer needs it.
                            </p>

                            <h2>3. Drip Drop Software Plans</h2>
                            <p>
                                If your company buys a paid Drip Drop plan, the price and billing interval shown at checkout apply to
                                your software subscription. Recurring plans are billed in advance and renew automatically unless you
                                cancel before renewal. An authorized company user can manage or cancel a plan in the web app under{' '}
                                <strong>Company Settings → Manage Subscriptions</strong>. For standard web plans, cancellation takes effect
                                at the end of the current billing period. Contact Drip Drop for software billing questions or refund requests.
                            </p>

                            <h2>4. Pool Service Agreements, Invoices, and Autopay</h2>
                            <p>
                                Your pool company issues its own estimates, service agreements, and invoices. The Platform may let you
                                accept an agreement electronically, approve a charge, or pay an invoice. Review the scope, price, billing
                                schedule, and terms before accepting. Stripe processes online payments. When a pool company uses its
                                connected Stripe account, payments are processed for that company.
                            </p>
                            <p>
                                If you authorize autopay, you authorize the charges described in the payment authorization you accept.
                                Use the available payment controls or contact your pool company to update or withdraw that authorization.
                                Ask your pool company about service charges, cancellations, credits, refunds, or disputes. Contact Drip Drop
                                for help using the Platform. Any rights you have under applicable law still apply.
                            </p>

                            <h2>5. User and Company Records</h2>
                            <p>
                                You keep any rights you have in the records, photos, messages, and documents you submit. You authorize
                                Drip Drop to store, process, display, and share that material as needed to operate the Platform, deliver
                                it to the intended recipients, and comply with applicable law. Submit material you have the right to use.
                                If your company enters customer or team information or enables technician location features, it is
                                responsible for the notices and permissions required for its use.
                            </p>

                            <h2>6. Intellectual Property</h2>
                            <p>
                                Drip Drop and its licensors retain ownership of the Platform and its original content, features, and
                                functionality. Use of our trademarks or trade dress with a product or service requires our prior written consent.
                            </p>

                            <h2>7. Suspension, Departure, and Account Deletion</h2>
                            <p>
                                We may suspend or terminate access for a breach of these Terms or when needed to protect the Platform,
                                its users, or others. When a company removes your access, your ability to use its workspace ends.
                                Service, agreement, and billing records may remain available to the company, subject to applicable law
                                and the <Link to="/privacyPolicy">Privacy Policy</Link>.
                            </p>
                            <p>
                                You can request deletion of your personal account as described in the Privacy Policy. If you manage a
                                company workspace, arrange any necessary ownership transfer and use the billing controls to cancel a
                                software plan you wish to end. To cancel pool service or change a homeowner payment authorization,
                                follow the relevant service or payment terms. Amounts already owed remain due under the applicable agreement.
                            </p>

                            <h2>8. Limitation of Liability</h2>
                            <p>
                                To the extent permitted by law, Drip Drop and its directors, employees, partners, agents, suppliers,
                                and affiliates are not liable for indirect, incidental, special, consequential, or punitive damages,
                                including loss of profits, data, use, or goodwill arising from access to, use of, or inability to use
                                the Platform. Any protections that applicable law requires remain in effect.
                            </p>

                            <h2>9. Governing Law</h2>
                            <p>
                                California law governs these Terms without regard to its conflict-of-law rules, subject to any
                                mandatory protections that apply where you live.
                            </p>

                            <h2>10. Changes to These Terms</h2>
                            <p>
                                We’ll give you at least 30 days’ notice before revised Terms take effect. The notice will state when
                                the revised Terms apply. By continuing to use the Platform after that date, you agree to the revised
                                Terms. Where required by law, we’ll ask for your acceptance separately.
                            </p>

                            <h2>11. Contact Us</h2>
                            <p>
                                For questions about these Terms or Drip Drop software billing, email
                                {' '}<a href="mailto:info@dripdrop-poolapp.com">info@dripdrop-poolapp.com</a>.
                            </p>
                        </div>
                    </div>
                </section>
            </div>

            <Footer />
        </div>
    );
}
