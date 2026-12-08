const webSettings = [
    ['General', 'Setup Guide, Change Selected Company, Manage Subscriptions, Company Information, Company Settings.'],
    ['Configuration', 'Job Templates, Email Configuration, Task Groups, Text Templates, Readings & Dosages, User Roles, User Onboarding Checklist, Customer Onboarding Pipeline, Tester Strips.'],
    ['Billing & Payroll', 'Switch to Accounting Mode, Customer Billing, Payroll Setup, Products, Vendor Items, Service Catalog, Service Agreement Templates.'],
    ['Other', 'Vendors, Fleet, Reports.'],
    ['Data Uploads', 'Vendor Item Upload, Customer Export Upload, Equipment Upload, Service History Upload, Performance History Upload (Murdock Only).'],
    ['Data Exports', 'Customer Export, Service Location Export, Equipment Export, Service History Export, Performance History Export (Murdock Only), Stop Data.'],
];

const settingsByArea = [
    ['Company & Plan', 'Company Information and the Public Page share contact, branding and coverage fields. Public Page also manages bio and directory visibility. Manage Subscriptions handles the plan the company pays Drip Drop for. The Setup Guide tracks shared setup progress.'],
    ['People & Access', 'User Roles define permissions, dashboard scope and customer tag visibility. Company Users and Directory manage invitations, membership, role assignment, worker type, and individual access exceptions. The User Onboarding Checklist defines reusable steps. The Onboarding Matrix tracks staff progress.'],
    ['Customers & Leads', 'Customer Onboarding Pipeline defines stages, order, active status, links and Lead Sources. Pipeline Settings is also available in Migration. Customer Tag Helper manages tag assignments. Customer records hold their own setup, including location access and equipment service intervals.'],
    ['Field Operations', 'Company Settings controls required employee route mileage, who can offer full or partial routes and one-off or recurring work, approvals for posting and assignment, and coverage review or notification. Planned Routes and Recurring Service Stops hold the technician, day, cadence and visit defaults. Fleet manages vehicles.'],
    ['Field Templates', 'Job Templates define reusable scope, pricing, tasks, planned visits, products and technician availability. Task Groups define reusable default checklists. Readings & Dosages define units, thresholds, linked dosages, amounts, prices and field editability. Tester Strips, when enabled, maps strip pads to company reading templates.'],
    ['Communications', 'Email Configuration controls sender and reply-to addresses, the company service email switch, photo requirements, completion templates, and per-customer recipient exceptions. Text Templates provide reusable SMS drafts reviewed by the technician before sending.'],
    ['Customer Billing & Sales', 'Company Settings holds the labor price multiplier, the customer billing switch, the agreement acceptance default and approved-part invoice delivery. The owner’s Stripe Billing screen shows account and payout readiness and has agreement automation and shopping item invoice controls. Service Agreement Templates define reusable terms and billing defaults. The individual agreement and billing plan hold customer-specific pricing, collection and timing.'],
    ['Recurring Chemical Billing', 'The company-level opt-in is in Company Settings under Billing and applies to eligible stops completed after enabling it. Dosage templates hold unit prices, and agreement terms determine which chemicals are included or charged separately.'],
    ['Payroll', 'Company Settings controls payroll enablement and offer incentives. Payroll Setup covers pay types, technician rates, production or hourly sources, stacking, commercial and spa rules, overrides, approval locks and recalculation. Use the Payroll workspace for reviews and statements.'],
    ['Products & Purchasing', 'Products are sellable catalog items. Vendor Items hold supplier SKUs and purchasing costs. Vendors holds supplier records. Service Catalog defines billable services, recurring charges, fees, discounts and related labor pricing.'],
    ['Data & Tools', 'Migration, Data Uploads and Data Exports handle imports and exports. Reports and Books support saved report definitions. Stop Data displays captured visit data. Accounting Mode opens receivables, reconciliation, payouts and accounting tools.'],
    ['Personal & Platform', 'Navigation Order and bookmarks, selected company, account security, iOS display preferences and contractor mileage prompts apply to the signed-in user. Admin Feature Flags and shared tester strip profiles govern platform availability. Company verification, provider readiness and sequence counters are managed by the system.'],
];

const proposedSections = [
    ['Company & Plan', 'Company info, service coverage, public profile, Drip Drop plan and setup guide.'],
    ['People & Access', 'Users, invites, roles, dashboard and customer tag access, and staff onboarding.'],
    ['Customers & Leads', 'Lead questions, lead sources, onboarding stages and customer tags.'],
    ['Field Operations', 'Routing and mileage policies, offered work, templates, readings, dosages and tester strips.'],
    ['Communications', 'Sender settings, service emails, customer exceptions and text templates.'],
    ['Customer Billing & Sales', 'Stripe connection, billing defaults, invoice and chemical policies, labor pricing, service catalog and agreement templates.'],
    ['Payroll', 'Payroll enablement, pay types, rates and calculation rules.'],
    ['Products & Purchasing', 'Products, vendor items, suppliers and supplier imports.'],
    ['Data & Tools', 'Imports, exports and links to Reports, Stop Data and Accounting.'],
];

export default function CompanySettingsDocumentation() {
    return (
        <>
            <section id="company-settings" aria-labelledby="company-settings-title" className="scroll-mt-6 rounded-xl border border-slate-800/60 bg-slate-950 p-6 shadow-2xl">
                <h2 id="company-settings-title" className="text-2xl font-bold text-slate-100">Company Settings</h2>
                <p className="mt-3 text-base leading-7 text-slate-400">
                    Start at <code className="text-slate-200">/company/settings</code> on web or Company Settings on iOS. Role access, company ownership, feature flags and the iOS layout determine which controls appear.
                </p>

                <h3 className="mb-3 mt-6 text-lg font-semibold text-slate-100">Web Settings hub</h3>
                <p className="mb-4 text-sm leading-6 text-slate-300">The workspace inventory lists 35 page links. Navigation Order appears below the groups and saves the signed-in user’s sidebar preferences.</p>
                <SettingsRows rows={webSettings} />

                <h3 className="mb-3 mt-6 text-lg font-semibold text-slate-100">iOS Settings layouts</h3>
                <SettingsRows rows={[
                    ['Classic', 'Company switcher, display preferences, Approved-Part Invoices, subscriptions, company information, email, reports, task groups, readings and dosages, Data Base, roles, job templates, terms templates and payroll. The grouped settings list is shown on iPhone.'],
                    ['Reimagined', 'Subscriptions, company info, email, reports, task groups, readings and dosages, Product Catalog, Vendor Items, roles, job templates, terms templates and payroll. Product Catalog and Vendor Items have separate tiles. Approved-Part Invoices has a row in the classic layout.'],
                ]} />

                <h3 className="mb-3 mt-6 text-lg font-semibold text-slate-100">Settings by workflow</h3>
                <SettingsRows rows={settingsByArea} />

                <h3 className="mb-3 mt-6 text-lg font-semibold text-slate-100">In development</h3>
                <SettingsRows rows={[
                    ['Lead Settings', 'Company private-note questions are being added under Leads. Staff can use the questions when opening a new lead or add them to an existing lead. Lead Sources stays in Customer Onboarding Pipeline.'],
                ]} />
            </section>

            <section id="proposed-settings-layout" aria-labelledby="settings-layout-title" className="scroll-mt-6 rounded-xl border border-slate-800/60 bg-slate-950 p-6 shadow-2xl">
                <h2 id="settings-layout-title" className="text-2xl font-bold text-slate-100">Proposed Settings Layout</h2>
                <p className="my-4 text-sm leading-6 text-slate-300">Give each shared value one editing home, retain links from its workflow, and use the same section names on web and iOS. Put company switching in the workspace header and personal choices in My Preferences.</p>
                <SettingsRows rows={proposedSections} />
            </section>

            <section id="settings-review" aria-labelledby="settings-review-title" className="scroll-mt-6 rounded-xl border border-slate-800/60 bg-slate-950 p-6 shadow-2xl">
                <h2 id="settings-review-title" className="mb-4 text-2xl font-bold text-slate-100">Settings Review Priorities</h2>
                <SettingsRows rows={[
                    ['Agreement billing', 'The owner’s Stripe Billing toggle can disagree with the effective subscription default in Company Settings. Verify both entry points on companies with older and newer billing settings.'],
                    ['Payroll access', 'The reimagined iOS Payroll Settings tile uses Terms Templates access. Classic iOS and web use Payroll access. Verify which roles can find the page and save changes in each layout.'],
                    ['Company identity and shared defaults', 'Choose one editor for fields shared by Company Information and Public Page. Apply the same approach to Payroll Enabled. Keep lead questions and lead sources close together.'],
                    ['Save behavior', 'Show which company a change affects and when it takes effect. Use staging records to check billing, payroll, email and route settings as owner, office staff, payroll manager and technician.'],
                ]} />
                <p className="mt-5 text-sm leading-6 text-slate-400">Reviewed in source December 5, 2026. Live company values, signed-in permissions, device behavior and payment-provider behavior require separate verification.</p>
            </section>
        </>
    );
}

function SettingsRows({ rows }) {
    return (
        <dl className="divide-y divide-slate-800 rounded-lg border border-slate-800/60 bg-slate-900/60">
            {rows.map(([name, description]) => (
                <div key={name} className="grid gap-2 px-4 py-3 md:grid-cols-3">
                    <dt className="text-sm font-semibold text-slate-100">{name}</dt>
                    <dd className="text-sm leading-6 text-slate-300 md:col-span-2">{description}</dd>
                </div>
            ))}
        </dl>
    );
}
