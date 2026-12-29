# SendGrid Template Map

This is the current backend email surface area and the matching Dynamic Template file to use in SendGrid.

## Already Covered

### Service Agreement / One-Time Estimate

- Template file: `docs/sendgrid-service-agreement-template.html`
- Preview JSON: [Service Agreement Visit Recap test data](sendgrid-service-agreement-visit-recap-test-data.json)
- Callable: `sendServiceAgreementEmail`
- Public review callable: `getPublicServiceAgreement`
- Public inspection report callable: `getPublicServiceAgreementInspectionReport`
- Backend template id source: `SEND_GRID_SERVICE_AGREEMENT_TEMPLATE_ID` or `SENDGRID_SERVICE_AGREEMENT_TEMPLATE_ID`
- Current fallback id: `d-866f4368544048aeabf108413f8b8c52`
- Customer review route: use `{{agreementUrl}}`; the backend builds `/customer/service-agreements/:agreementId?email=...&accessToken=...`.
- Inspection report variables: `includeInspectionReport`, `hasInspectionReport`, `inspectionReportUrl`, `inspectionReportTitle`, `inspectionReportCtaLabel`, `inspectionReportSummary`. Linked service stop reports should use `/customer/service-agreements/:agreementId/inspection-report?email=...&accessToken=...`.
- Notes: Current web job estimates create a sales agreement snapshot and send through this flow, so this template also covers one-time job estimates as long as the agreement title/line items/terms are populated as estimate content. The customer email link allows no-account review and acceptance through `getPublicServiceAgreement` and `acceptPublicSalesServiceAgreement`; portal access and billing setup still prompt sign-in or account creation.

### Service Stop Report / Weekly Service Report

- Template file: `docs/sendgrid-service-stop-report-template.html`
- Preview JSON: [Weekly Service Report test data](sendgrid-service-stop-report-test-data.json)
- Callable: `sendServiceReportOnFinish`
- Backend template id source: company email configuration `sendGridTemplateId`
- Current fallback id: `d-a987a065df0e43378dafd14c1b7ee419`
- Account button: `primaryCustomerUrl` opens the matching customer invitation for an unlinked homeowner, or their service report after linking. Signup and sign-in links preserve the invitation in `redirect`.
- Notes: Used for route, job visit summary, customer relationship visit recap, and other service stop recap categories unless the company category settings override the template id.

## Added Here

### Sales Invoice

- Template file: `docs/sendgrid-sales-invoice-template.html`
- Callable: `sendSalesInvoiceEmail`
- Backend template id source: `SEND_GRID_SALES_INVOICE_TEMPLATE_ID` or `SENDGRID_SALES_INVOICE_TEMPLATE_ID`
- Current fallback behavior: sends generated fallback HTML when no template id is configured.

### Job Estimate Recap

- Template file: `docs/sendgrid-job-estimate-recap-template.html`
- Preview JSON: [Job Estimate Recap test data](sendgrid-job-estimate-recap-test-data.json)
- Callable: `sendJobEstimateEmail`
- Backend template id source: currently hardcoded as `d-566087cd96864db0a07167e8a080cc12`
- Notes: I do not see the current web UI calling this callable. It may still matter for iOS or legacy flows.

### Legacy Invoice

- Template file: `docs/sendgrid-legacy-invoice-template.html`
- Preview JSON: [Invoice test data](sendgrid-legacy-invoice-test-data.json)
- Callable: `sendInvoiceEmail`
- Backend template id source: currently hardcoded as `d-16d13e4c5d7e4c6f91667c76a3513c41`
- Notes: This is different from the newer sales invoice flow.

### Payment Confirmation

- Template file: `docs/sendgrid-payment-confirmation-template.html`
- Preview JSON: [Payment Confirmation test data](sendgrid-payment-confirmation-test-data.json)
- Callable: `sendPaymentConfirmationEmail`
- Backend template id source: currently hardcoded as `d-6f7f138176c747be80aabd671e67577a`

## Preview Photo Credits

- [Backyard Las Vegas Pool](https://commons.wikimedia.org/wiki/File:Backyard_Las_Vegas_Pool.jpg) by Mwirig
- [Residential pool, Escambia County Florida](https://commons.wikimedia.org/wiki/File:Residential_pool,_Escambia_County_Florida_August_2021_01.jpg) by Infrogmation

Both sample photos are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## Shared Customer Access Variables

Several newer templates may receive these fields:

- `customerActionUrl`
- `customerPortalUrl`
- `claimAccountUrl`
- `homeownerSignInUrl`
- `homeownerSignUpUrl`
- `primaryCustomerUrl`
- `shouldShowClaimAccountLink`
- `deliveryMode`
- `intendedCustomerEmail`
- `actualRecipientEmail`
