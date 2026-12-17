# Email workflow setup

In **Admin Console → Company Profile → External Connections**, set **Email delivery** to **Off**, **Email forwarding**, or **Connect Gmail**. New companies start with delivery off. Email QuickBooks Estimates and Email Alpha Receipts each have their own switch. Murdock also has a **Murdock HQ Leads** switch, off until enabled. Companies with an active forwarding setup carry it over automatically.

## SendGrid inbound mail

1. Choose a dedicated inbound hostname for the environment and add the SendGrid Inbound Parse MX record. Use a different hostname for each Firebase environment.
2. Create a SendGrid Inbound Parse webhook for that hostname and point it to the deployed `receiveCompanyWorkflowEmail` HTTPS function. Use the default parsed payload format so the endpoint receives the SMTP envelope, DKIM results, decoded email body, and attachments.
3. Attach a SendGrid Inbound Parse security policy with signature verification enabled. In the environment-specific Firebase Functions dotenv file, set `EMAIL_WORKFLOW_INBOUND_DOMAIN` to the hostname and `EMAIL_WORKFLOW_SENDGRID_PUBLIC_KEY` to the policy's public verification key in base64 DER or PEM form. These variables are optional for deployments where inbound delivery is still being set up.
4. Deploy the functions for that environment with the parameters set.

[SendGrid Inbound Parse configuration](https://www.twilio.com/docs/sendgrid/for-developers/parsing-email/setting-up-the-inbound-parse-webhook) · [SendGrid webhook signatures](https://www.twilio.com/docs/sendgrid/for-developers/parsing-email/securing-your-parse-webhooks)

## Email forwarding for a company

1. In **Admin Console → Company Profile → External Connections**, choose **Email forwarding**, enable the workflow, and copy its forwarding address.
2. Add the address in the company's existing Gmail inbox. Refresh delivery status on the Drip Drop company profile to retrieve Gmail's verification link or code and finish confirming the address.
3. Set up one Gmail filter per enabled workflow and select its Drip Drop address as the forwarding target. For QuickBooks, match the sender `quickbooks@notification.intuit.com` and approved-estimate subjects. For Alpha, match the vendor sender and the invoice, credit memo, or return authorization subjects you want in review. Keep Gmail's account-wide forwarding off.
4. Forward a test message through each rule. Check the delivery result in the company profile. The receiver looks for passing vendor DKIM as reported by SendGrid, so use a live automated forward to confirm each sender and filter combination.

[Gmail forwarding filters](https://support.google.com/mail/answer/10957?hl=en)

## Murdock HQ Leads

Enable **Murdock HQ Leads** in External Connections. With **Connect Gmail**, the connected inbox is checked for both **New Lead** and **New Contact Inquiry** notices. With **Email forwarding**, use the same Murdock HQ Leads address for both. In Gmail, set the filter's **From** field to `noreply@resend.murdockpoolservice.com` and **Has the words** to `{subject:"New Lead" subject:"New Contact Inquiry"}`.

A new, authenticated HQ notice creates a pending lead in **Leads** and an unread company alert that opens it. The import records contact details, the property address, and the requested service. Contact inquiries also include the customer's message. When the notice reports a property type or SMS consent, those fields are captured, with consent stored in company private notes. Delivery retries share a lead and alert using the HQ lead ID or original message ID. Gmail imports within the connection's active sync window.

## Connect Gmail pilot

1. In Google Cloud, enable the Gmail API and create a dedicated web OAuth client in a pilot project. Add the Murdock mailbox to the consent audience or test users. If the Google app uses the external Testing audience, its Gmail refresh token expires after seven days.
2. Set the authorized redirect URI to `https://us-central1-<firebase-project>.cloudfunctions.net/companyGmailOAuthCallback`. Request `https://www.googleapis.com/auth/gmail.readonly` for the Gmail connection.
3. In the environment-specific Functions dotenv file, set `EMAIL_WORKFLOW_GMAIL_APP_ORIGIN` to the Drip Drop web origin (for example, `https://dripdrop-poolapp.com`) and `EMAIL_WORKFLOW_GMAIL_MAILBOXES` to a JSON object mapping the pilot company ID to an exact inbox email or an exact mailbox domain (for example, `@murdockpoolservice.com`). The OAuth app's Google audience also has to permit the chosen account. For an External app in Testing, add each inbox as a test user. An Internal app in the company's Google Workspace organization can offer authorization to users in that organization.
4. Create the Firebase Secret Manager secret `EMAIL_WORKFLOW_GMAIL_OAUTH` for the Firebase environment. Its JSON fields are `clientId`, `clientSecret`, and `encryptionKey`. Generate the encryption key from 32 random bytes and encode it in base64. Keep the value in Secret Manager and keep the same encryption key when updating the OAuth client secret.
5. Deploy the admin web page and Functions `manageCompanyEmailConnections`, `receiveCompanyWorkflowEmail`, `beginCompanyGmailConnection`, `companyGmailOAuthCallback`, and `syncCompanyGmailWorkflows` from the same release. The existing Firestore rules protect the connection and credential records.
6. In the Murdock company profile, choose **Connect Gmail → Authorize Gmail** and approve access as the enrolled mailbox owner. Check the connected account and turn on the workflows you want to pilot. Forwarding remains active until Gmail authorization succeeds.
7. Use fresh vendor and QuickBooks messages for the pilot. Newly connected mailboxes start at authorization time. The scheduled check runs every five minutes and leaves messages in Gmail. For an approved domain, use **Change Gmail account** to authorize a replacement inbox and queue revocation for the previous one. The company profile shows the last sync and prompts for reconnection if Google revokes or expires access. Choose **Off** or **Email forwarding** to end Gmail sync and queue revocation of the Gmail grant.

[Google server-side OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server) · [Gmail API permissions](https://developers.google.com/workspace/gmail/api/auth/scopes)

## Verify the pilot

- In **Job Billing → Plan Estimates and Snapshot → Refine Estimate**, save a separate QuickBooks estimate number for each plan. A verified approval appears on the matching plan with its source email and a job history entry. The job moves to **Accepted** and appears as **Unscheduled** when it has no scheduled work. Jobs in later billing stages keep their current status. Use **Apply approval to job** when an older recorded approval still needs to update the billing status.
- Open the Alpha Water invoice or credit alert to review its draft, compare it to the source, and save it. A delivery retry uses the existing draft and alert.
- Confirm a new technician spelling and remember it. The custom Alpha Water importer and emailed receipt review use the same company aliases. Use **Manage Technician Aliases** to correct or disable a match and inspect the receipts that used it. Murdock can reach the aliases from Receipts while email forwarding is off.
- Check a vendor credit memo or an invoice with negative lines. The imports preserve the signed amounts and flag the document for credit review. Emailed documents remain in Receipt Reconciliation while the original invoice and credit are reviewed.
- Turn each workflow off independently and confirm its company controls and email processing are disabled.
