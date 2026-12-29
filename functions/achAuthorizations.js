const admin = require('firebase-admin');
const {onCall} = require('firebase-functions/v2/https');
const {createHash} = require('node:crypto');
const {requireBillingActor} = require('./billingAccess');
const {documentId, fail} = require('./companyActor');

const maxBytes = 5 * 1024 * 1024;
const fileTypes = {
  'application/pdf': Buffer.from('%PDF-'),
  'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]),
  'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
};
const prefix = (companyId, customerId) => `billing-ach-authorizations/${companyId}/${customerId}/`;
function authorizationId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    fail('invalid-argument', 'Select a valid ACH authorization document.');
  }
  return value;
}

async function readAuthorization(bucket, companyId, customerId, value) {
  const id = authorizationId(value);
  const file = bucket.file(`${prefix(companyId, customerId)}${id}`);
  const [metadata] = await file.getMetadata().catch(error => {
    if (Number(error.code) === 404) fail('not-found', 'That ACH authorization is unavailable for this customer.');
    throw error;
  });
  return {file, metadata, id};
}

function summary(id, metadata) {
  return {
    id, signedOn: metadata.metadata.signedOn, last4: metadata.metadata.last4,
    uploadedAt: metadata.timeCreated, contentType: metadata.contentType,
  };
}

function createAchAuthorizations(db, getBucket, now = () => new Date()) {
  return async request => {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const customerId = documentId(data.customerId, 'Customer');
    const actor = await requireBillingActor(db, companyId, request.auth?.uid);
    const customer = await db.collection('companies').doc(companyId).collection('customers').doc(customerId).get();
    if (!customer.exists) fail('not-found', 'Select a customer in this company.');
    const bucket = getBucket();

    if (data.action === 'list') {
      const path = prefix(companyId, customerId);
      const [files] = await bucket.getFiles({prefix: path});
      const documents = files.map(file => summary(file.name.slice(path.length), file.metadata));
      documents.sort((left, right) => right.uploadedAt.localeCompare(left.uploadedAt));
      return {documents};
    }

    if (data.action === 'download') {
      const {file, metadata, id} = await readAuthorization(bucket, companyId, customerId, data.authorizationId);
      const [bytes] = await file.download();
      return {...summary(id, metadata), bytes: bytes.toString('base64')};
    }

    if (data.action !== 'upload') fail('invalid-argument', 'Choose a document action.');
    if (data.redactionConfirmed !== true) fail('invalid-argument', 'Confirm that full bank details are redacted.');
    const id = authorizationId(data.authorizationId);
    const {signedOn, last4, bytes, contentType} = data;
    const signedAt = new Date(`${signedOn}T00:00:00Z`);
    if (typeof signedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(signedOn) ||
        !Number.isFinite(signedAt.getTime()) || signedAt.toISOString().slice(0, 10) !== signedOn ||
        signedOn > now().toISOString().slice(0, 10) || typeof last4 !== 'string' || !/^\d{4}$/.test(last4)) {
      fail('invalid-argument', 'Enter the date signed and the last four digits of the bank account.');
    }
    const type = Object.hasOwn(fileTypes, contentType) ? fileTypes[contentType] : null;
    if (!type || typeof bytes !== 'string' || bytes.length > Math.ceil(maxBytes / 3) * 4) {
      fail('invalid-argument', 'Use a PDF, JPEG, or PNG file up to 5 MB.');
    }
    const contents = Buffer.from(bytes, 'base64');
    if (contents.length > maxBytes || !contents.subarray(0, type.length).equals(type)) {
      fail('invalid-argument', 'The file contents must match the selected document type.');
    }
    const digest = createHash('sha256').update(contents).digest('hex');
    const file = bucket.file(`${prefix(companyId, customerId)}${id}`);
    try {
      await file.save(contents, {
        resumable: false,
        preconditionOpts: {ifGenerationMatch: 0},
        metadata: {contentType, cacheControl: 'private, no-store', contentDisposition: 'attachment',
          metadata: {signedOn, last4, uploadedBy: actor.uid, digest}},
      });
    } catch (error) {
      if (Number(error.code) !== 412) throw error;
    }
    const {metadata} = await readAuthorization(bucket, companyId, customerId, id);
    if (metadata.metadata.digest !== digest || metadata.metadata.signedOn !== signedOn ||
        metadata.metadata.last4 !== last4 || metadata.contentType !== contentType) {
      fail('already-exists', 'Retry the original upload or select a new authorization document.');
    }
    return {document: summary(id, metadata)};
  };
}

exports.createAchAuthorizations = createAchAuthorizations;
exports.readAuthorization = readAuthorization;
exports.manageAchAuthorization = onCall({memory: '256MiB'}, request =>
  createAchAuthorizations(admin.firestore(), () => admin.storage().bucket())(request));
