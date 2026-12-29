import React from 'react';
import PublicHeader from '../../layout/PublicHeader';
import Footer from '../../layout/Footer';

export default function PrivacyPolicy() {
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
                        <h1 className="text-4xl md:text-5xl font-bold">Privacy Policy</h1>
                        <p className="mt-4 text-gray-600">Draft for review</p>
                    </div>
                </header>

                {/* Privacy Policy Content */}
                <section className="py-20">
                    <div className="container mx-auto px-4 max-w-4xl">
                        <div className="prose max-w-none">
                            <p>
                                <strong>Drip Drop Pool App</strong> (“Drip Drop,” “we,” or “us”) provides software that pool service
                                companies and their teams use to run their businesses and that homeowners use to manage their pool care.
                                This policy explains how we handle personal information through <strong>dripdrop-poolapp.com</strong>,
                                our mobile apps, and related services (the “Platform”). It also covers information a pool company adds
                                to the Platform about its customers or team members.
                            </p>

                            <h2>1. Information We Collect</h2>
                            <ul>
                                <li>
                                    <strong>Account and contact details.</strong> Names, email addresses, phone numbers, sign-in
                                    information, profile details, company memberships, roles, and invitations.
                                </li>
                                <li>
                                    <strong>Customer and service records.</strong> You or your pool company may enter contact details,
                                    service addresses, pool and equipment details, gate codes or access instructions, service requests,
                                    technician notes, photos, and service reports. A company can add a customer record before that
                                    customer creates an account.
                                </li>
                                <li>
                                    <strong>Agreements and payments.</strong> Estimates, signed agreements and their acceptance records,
                                    invoices, receipts, payment authorizations, and transaction history. Stripe processes payment details.
                                    Drip Drop receives related records such as payment method type, masked details, amounts, and payment status.
                                </li>
                                <li>
                                    <strong>Team and work records.</strong> Assignments, work and time records, route history, and pay
                                    or payout records where a company uses those features.
                                </li>
                                <li>
                                    <strong>Communications and usage.</strong> Support requests, feedback, and messages where messaging
                                    is available. We and our providers may also receive IP addresses, browser and device details,
                                    access times, pages viewed, app activity, and notification tokens.
                                </li>
                            </ul>

                            <h2>2. Technician Location During Routes</h2>
                            <p>
                                When a technician grants location permission and starts an active route, the iOS app can collect
                                and send precise location points, including while the app is in the background. We store each
                                point with its timestamp, the route ID, and the technician’s name and account ID.
                                The app uses location to show route progress and prompt technicians near scheduled stops.
                                Authorized staff at the technician’s company can view route locations and history.
                            </p>
                            <p>
                                Technicians can pause tracking or finish the route in the app, or turn off location permission
                                for Drip Drop in iOS Settings. Location points already collected may remain in the company’s
                                route history as needed to review completed work and resolve disputes. The Retention and Account
                                Deletion section below explains how to request deletion.
                            </p>

                            <h2>3. How We Use Information</h2>
                            <ul>
                                <li>Set up and secure accounts, manage company access, and provide customer and technician tools.</li>
                                <li>Support scheduling, routing, service reports, estimates, agreements, billing, and payment records.</li>
                                <li>Send invitations, account notices, service reminders, reports, invoices, and support replies.</li>
                                <li>Understand usage, troubleshoot problems, prevent fraud, and improve the Platform.</li>
                                <li>Meet legal obligations, maintain business records, and resolve disputes.</li>
                            </ul>
                            <p>
                                You can manage available notification preferences in the Platform or your device settings.
                                If we send promotional emails, you can unsubscribe using the link in the message.
                                We may still send messages about your account, services, or payments.
                            </p>

                            <h2>4. Who Receives Information</h2>
                            <p>
                                We <strong>do not sell your personal information</strong>. We share information as described below.
                            </p>
                            <ul>
                                <li>
                                    <strong>Pool companies and their authorized teams.</strong> Pool companies use customer, service,
                                    billing, and work records in their workspace. Staff and technicians receive access according to
                                    their roles. Homeowners can receive service reports, estimates, agreements, and invoices from their pool company.
                                </li>
                                <li>
                                    <strong>Providers that operate the Platform.</strong> Google Firebase supports sign-in, hosting,
                                    storage, analytics, and notifications. Stripe processes payments and supports connected billing
                                    accounts for pool companies. SendGrid delivers emails such as invitations, service reports, and billing notices.
                                    We require providers acting on our behalf to protect the information they process for us
                                    in accordance with this policy.
                                </li>
                                <li>
                                    <strong>Integrations you or your company enable.</strong> We share the information needed to run an
                                    integration you authorize, where available. The integration provider’s terms and privacy practices
                                    govern how it handles information it receives.
                                </li>
                                <li>
                                    <strong>Legal and safety needs.</strong> We may disclose information to comply with legal obligations,
                                    respond to lawful requests, resolve disputes, or protect people, property, or the Platform.
                                </li>
                            </ul>

                            <h2>5. Cookies and Analytics</h2>
                            <p>
                                Our website uses browser storage and similar technologies for sign-in and preferences. Where enabled,
                                Google Analytics helps us understand how people use the site. It may use cookies or similar identifiers
                                and receive information about visits and interactions. Google explains how it handles information
                                from sites and apps that use its services in its{' '}
                                <a href="https://policies.google.com/technologies/partner-sites">privacy and terms notice</a>.
                                You can manage cookies through your browser. Restricting browser storage may affect sign-in and other features.
                            </p>

                            <h2>6. Retention and Account Deletion</h2>
                            <p>
                                We keep personal information for as long as needed for the purpose it was collected. Retention depends
                                on the type of record, whether an account or company workspace is active, and whether legal, accounting,
                                security, or dispute-resolution needs require us to keep it. For example, invoices and payment records
                                may be kept after an account is deleted to meet financial recordkeeping obligations.
                            </p>
                            <p>
                                To request account deletion on iOS, go to <strong>Settings → Account → Delete Account</strong>.
                                On the web, look for <strong>Delete Account</strong> in your company profile or homeowner settings.
                                You can also request deletion by emailing <a href="mailto:info@dripdrop-poolapp.com">info@dripdrop-poolapp.com</a>.
                                We may verify your identity. The in-app and web request forms provide a reference
                                and a 30-day review window. We’ll email you when deletion is complete.
                            </p>
                            <p>
                                When we complete a request, we delete the account and associated personal information subject to
                                applicable retention requirements. A pool company may still need service, agreement, or billing records
                                for its own business or legal purposes. For requests about records your pool company controls, you may
                                contact the company directly or ask us to help direct your request.
                            </p>

                            <h2>7. Security</h2>
                            <p>
                                We use safeguards including encryption in transit and access controls to protect personal information.
                                Online systems carry a risk of unauthorized access or loss.
                            </p>

                            <h2>8. Your Privacy Choices and Rights</h2>
                            <p>
                                Depending on applicable law, you may be able to access, correct, or delete your personal information,
                                obtain a copy, or withdraw consent for certain uses. Contact us at
                                {' '}<a href="mailto:info@dripdrop-poolapp.com">info@dripdrop-poolapp.com</a> to exercise your rights.
                                You can revoke device permissions, including location and notifications, in device settings.
                            </p>

                            <h2>9. Children’s Privacy</h2>
                            <p>
                                The Platform is for adults. We do not knowingly collect personal information directly from children
                                under 13. If you believe a child has provided us with personal information, contact us so we can respond.
                            </p>

                            <h2>10. Updates to This Policy</h2>
                            <p>
                                We’ll post an updated policy on this page with its effective date. For significant changes, we may
                                also notify you by email or in the Platform and will provide any notice required by applicable law.
                            </p>

                            <h2>11. Contact Us</h2>
                            <p>
                                Contact us with questions about this policy or your personal information.
                            </p>
                            <address className="not-italic">
                                <strong>Drip Drop Pool App</strong><br />
                                Email: <a href="mailto:info@dripdrop-poolapp.com">info@dripdrop-poolapp.com</a><br />
                                Phone: (619) 324-3222<br />
                                Website: <a href="https://dripdrop-poolapp.com">dripdrop-poolapp.com</a>
                            </address>
                        </div>
                    </div>
                </section>
            </div>

            <Footer />
        </div>
    );
}
