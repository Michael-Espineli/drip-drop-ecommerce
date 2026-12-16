const { randomUUID } = require("node:crypto");
const { companyActor, can, documentId, fail } = require("./companyActor");
const { HttpsError } = require("./appErrors");
const { canAccessCustomerArea } = require("./customerAreaAccess");
const { assertCustomerBillingResetIdle } = require("./companyBillingResetState");

const list = (value) => Array.isArray(value) ? value : [];
const tags = (value) => typeof value === "string" ? value.split(",") : list(value);
const hasAddress = (address) => Boolean(
  cleanString(address?.streetAddress ?? address?.address) || cleanString(address?.city) || cleanString(address?.zip ?? address?.zipCode)
);

const customerIdTargets = [
  { scope: "company", collectionName: "serviceLocations", label: "Service locations" },
  { scope: "company", collectionName: "bodiesOfWater", label: "Bodies of water" },
  { scope: "company", collectionName: "equipment", label: "Equipment" },
  { scope: "company", collectionName: "serviceStops", label: "Service stops" },
  { scope: "company", collectionName: "stopData", label: "Stop data" },
  { scope: "company", collectionName: "recurringServiceStop", label: "Recurring service stops" },
  { scope: "company", collectionName: "workOrders", label: "Jobs" },
  { scope: "company", collectionName: "repairRequests", label: "Repair requests" },
  { scope: "company", collectionName: "purchasedItems", label: "Purchased items" },
  { scope: "company", collectionName: "shoppingList", label: "Shopping list items" },
  { scope: "root", collectionName: "homeownerRepairRequests", companyField: "companyId", label: "Homeowner repair requests" },
  { scope: "root", collectionName: "homeownerServiceRequests", companyField: "companyId", label: "Homeowner service requests" },
  { scope: "root", collectionName: "linkedInvite", companyField: "companyId", label: "Customer account invites" },
  { scope: "root", collectionName: "customerPartApprovals", companyField: "companyId", label: "Part approvals" },
  { scope: "root", collectionName: "contracts", companyField: "companyId", label: "Legacy contracts" },
  { scope: "root", collectionName: "salesBillingProfiles", companyField: "companyId", label: "Billing profiles" },
  { scope: "root", collectionName: "salesAgreements", companyField: "companyId", label: "Sales agreements" },
  { scope: "root", collectionName: "salesBillingSubscriptions", companyField: "companyId", label: "Billing subscriptions" },
  { scope: "root", collectionName: "salesInvoices", companyField: "companyId", label: "Sales invoices" },
  { scope: "root", collectionName: "salesPayments", companyField: "companyId", label: "Sales payments" },
].map((target) => ({ ...target, field: "customerId" }));

const otherReferenceTargets = [
  {
    scope: "root",
    collectionName: "customerCompanyRelationships",
    companyField: "companyId",
    field: "companyCustomerId",
    label: "Customer account relationships",
    nameFields: ["companyCustomerName"],
  },
  {
    scope: "root",
    collectionName: "homeownerServiceLocations",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Homeowner service locations",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "homeownerBodiesOfWater",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Homeowner bodies of water",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "homeownerEquipment",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Homeowner equipment",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "homeownerServiceStops",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Homeowner service stops",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "homeownerStopData",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Homeowner stop data",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "stopData",
    companyField: "linkedCompanyId",
    field: "linkedCompanyCustomerId",
    label: "Linked homeowner stop data",
    nameFields: ["customerName"],
  },
  {
    scope: "root",
    collectionName: "recurringContracts",
    companyField: "senderId",
    field: "receiverId",
    label: "Recurring contracts",
    nameFields: ["receiverName", "internalCustomerName", "customerName"],
  },
  { scope: "company", collectionName: "todoItems", field: "relatedEntity.id", label: "Customer todo links" },
  { scope: "company", collectionName: "alerts", field: "relatedEntity.id", label: "Customer alert links" },
];

const referenceTargets = [...customerIdTargets, ...otherReferenceTargets];
const childTargets = [
  { collectionName: "contacts" },
  { collectionName: "attachments", label: "Attachment links" },
  { collectionName: "notes", label: "Customer notes" },
  { collectionName: "expiredJobs", label: "Canceled job history" },
];

const billingCollections = new Set([
  "salesBillingProfiles", "salesBillingSubscriptions", "salesInvoices", "salesPayments", "customerPartApprovals",
]);

const cleanString = (value) => String(value ?? "").trim();
const cleanIdentity = (value) => cleanString(value).replace(/\s+/g, " ");

const normalizeCustomerDuplicateText = (value) =>
  cleanIdentity(value)
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");

const normalizeCustomerEmail = (value) => cleanIdentity(value).toLowerCase();

const normalizeCustomerPhone = (value) => cleanString(value).replace(/\D/g, "");

const uniqueStrings = (values = []) => {
  const seen = new Set();

  return values
    .map(cleanString)
    .filter(Boolean)
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

const addressKey = (address) =>
  normalizeCustomerDuplicateText(
    [
      address?.streetAddress ?? address?.address,
      address?.city,
      address?.state,
      address?.zip ?? address?.zipCode,
    ]
      .map(cleanString)
      .filter(Boolean)
      .join("|")
  );

const getCustomerDuplicateDisplayName = (customer = {}) => {
  if (customer.displayAsCompany) {
    const companyName = cleanIdentity(customer.company ?? customer.companyName);
    if (companyName) return companyName;
  }

  return (
    [customer.firstName, customer.lastName].map(cleanIdentity).filter(Boolean).join(" ") ||
    cleanIdentity(customer.customerName) ||
    cleanIdentity(customer.company ?? customer.companyName) ||
    cleanIdentity(customer.email) ||
    cleanIdentity(customer.id)
  );
};

const buildCustomerDuplicateKeys = (customer = {}) => {
  const displayName = normalizeCustomerDuplicateText(getCustomerDuplicateDisplayName(customer));
  const billingAddressKey = addressKey(customer.billingAddress ?? customer.address);
  const emails = uniqueStrings([
    customer.email,
    customer.customerEmail,
    ...list(customer.sourceContactFields?.emails),
  ]);
  const phones = uniqueStrings([
    customer.phoneNumber,
    customer.customerPhone,
    ...list(customer.sourceContactFields?.phones),
  ]);

  return uniqueStrings([
    ...emails.map(normalizeCustomerEmail).filter(Boolean).map((email) => `email:${email}`),
    ...phones
      .map(normalizeCustomerPhone)
      .filter((phone) => phone.length >= 7)
      .map((phone) => `phone:${phone.length > 10 ? phone.slice(-10) : phone}`),
    displayName && billingAddressKey ? `name_address:${displayName}|${billingAddressKey}` : "",
    customer.migrationSource?.sourceCustomerKey
      ? `migration_customer:${normalizeCustomerDuplicateText(customer.migrationSource.sourceCustomerKey)}`
      : "",
    customer.stripeCustomerId ? `stripe_customer:${cleanString(customer.stripeCustomerId)}` : "",
  ]);
};

const buildMergedBillingNotes = (primaryCustomer = {}, duplicateCustomer = {}, duplicateCustomerName = "") => {
  const primaryNotes = cleanString(primaryCustomer.billingNotes);
  const duplicateNotes = cleanString(duplicateCustomer.billingNotes);
  if (!duplicateNotes || duplicateNotes === primaryNotes) return primaryNotes;

  return uniqueStrings([
    primaryNotes,
    `Merged from ${duplicateCustomerName || duplicateCustomer.id}: ${duplicateNotes}`,
  ]).join("\n\n");
};

const buildPrimaryCustomerPayload = (primaryCustomer, duplicateCustomer, mergeId, mergedAt) => {
  const duplicateCustomerName = getCustomerDuplicateDisplayName(duplicateCustomer);
  const payload = {
    tags: uniqueStrings([...tags(primaryCustomer.tags), ...tags(duplicateCustomer.tags)]),
    duplicateKeys: uniqueStrings([
      ...list(primaryCustomer.duplicateKeys),
      ...list(duplicateCustomer.duplicateKeys),
      ...buildCustomerDuplicateKeys(primaryCustomer),
      ...buildCustomerDuplicateKeys(duplicateCustomer),
    ]),
    mergedCustomerIds: uniqueStrings([
      ...list(primaryCustomer.mergedCustomerIds),
      ...list(duplicateCustomer.mergedCustomerIds),
      duplicateCustomer.id,
    ]),
    mergeHistory: [
      ...(Array.isArray(primaryCustomer.mergeHistory) ? primaryCustomer.mergeHistory : []),
      {
        mergeId,
        mergedCustomerId: duplicateCustomer.id,
        mergedCustomerName: duplicateCustomerName,
        mergedAt: mergedAt.toISOString(),
      },
    ],
    billingNotes: buildMergedBillingNotes(primaryCustomer, duplicateCustomer, duplicateCustomerName),
    active: primaryCustomer.active !== false || duplicateCustomer.active === true,
    isActive: primaryCustomer.isActive !== false || duplicateCustomer.isActive === true,
    lastMergedAt: mergedAt,
    updatedAt: mergedAt,
  };

  [
    "firstName",
    "lastName",
    "email",
    "phoneNumber",
    "phoneLabel",
    "company",
    "linkedCustomerUserId",
    "linkedHomeownerUserId",
    "relationshipId",
    "customerCompanyRelationshipId",
    "linkedStatus",
    "linkedEmail",
    "linkedInviteId",
  ].forEach((field) => {
    if (!cleanString(primaryCustomer[field]) && cleanString(duplicateCustomer[field])) {
      payload[field] = duplicateCustomer[field];
    }
  });

  if (!hasAddress(primaryCustomer.billingAddress) && hasAddress(duplicateCustomer.billingAddress)) {
    payload.billingAddress = duplicateCustomer.billingAddress;
  }

  if (!primaryCustomer.linkedAt && duplicateCustomer.linkedAt) {
    payload.linkedAt = duplicateCustomer.linkedAt;
  }

  if (!primaryCustomer.displayAsCompany && duplicateCustomer.displayAsCompany && !cleanString(primaryCustomer.firstName)) {
    payload.displayAsCompany = true;
  }

  return payload;
};

const relationshipQuery = (db, companyId, customerId) => db.collection("customerCompanyRelationships")
  .where("companyId", "==", companyId)
  .where("companyCustomerId", "==", customerId);

async function readReferences(tx, db, company, duplicate) {
  const targets = await Promise.all(referenceTargets.map(async (target) => {
    const collection = target.scope === "company"
      ? company.collection(target.collectionName)
      : db.collection(target.collectionName).where(target.companyField, "==", company.id);
    let query = collection.where(target.field, "==", duplicate.id);
    if (target.field === "relatedEntity.id") query = query.where("relatedEntity.type", "==", "customer");

    const { docs } = await tx.get(query);
    return { target, docs };
  }));

  const children = await Promise.all(childTargets.map(async (target) => {
    const { docs } = await tx.get(duplicate.ref.collection(target.collectionName));
    return { target, docs };
  }));

  return { targets, children };
}

function homeownerIds(customer, relationships) {
  return new Set([
    customer.linkedCustomerUserId,
    customer.linkedHomeownerUserId,
    ...relationships.map(doc => doc.get("homeownerUserId")),
  ].map(cleanString).filter(Boolean));
}

function referencePayload(target, data, primary, duplicateId, mergeId, mergedAt) {
  const patch = { mergedFromCustomerId: duplicateId, customerMergeId: mergeId, updatedAt: mergedAt };
  if (target.field === "relatedEntity.id") {
    return { ...patch, "relatedEntity.id": primary.id, "relatedEntity.label": primary.name };
  }

  patch[target.field] = primary.id;
  if (target.field === "customerId" || Object.hasOwn(data, "customerName")) patch.customerName = primary.name;
  for (const field of target.nameFields || []) patch[field] = primary.name;
  return patch;
}

function customerChildPayload(collectionName, snapshot, primary, duplicateId, mergeId, mergedAt) {
  const data = snapshot.data();
  if (collectionName === "attachments") return data;
  if (collectionName === "contacts") {
    return { ...data, id: snapshot.id, mergedFromCustomerId: duplicateId, customerMergeId: mergeId, updatedAt: mergedAt };
  }
  return { ...data, customerId: primary.id, customerName: primary.name };
}

function moveSummary(targets, children) {
  const targetCounts = [...targets, ...children]
    .filter(({ target, docs }) => target.label && docs.length)
    .map(({ target, docs }) => ({ label: target.label, collectionName: target.collectionName, count: docs.length }));
  return {
    targets: targetCounts,
    totalReferences: targetCounts.reduce((total, item) => total + item.count, 0),
    contacts: children.find(({ target }) => target.collectionName === "contacts").docs.length,
  };
}

function requirePermission(actor, id, message) {
  if (!can(actor, id)) throw new HttpsError("permission-denied", message, { permissionId: id });
}

function requireLinkedRecordPermissions(actor, targets) {
  if (targets.some(({ collectionName }) => billingCollections.has(collectionName))) {
    requirePermission(actor, "404", "Manage Customer Billing permission is required to merge these customers' billing records.");
  }
  if (targets.some(({ collectionName }) => collectionName === "salesAgreements") &&
      !can(actor, "434") && !can(actor, "404")) {
    fail("permission-denied", "Update Service Agreements or Manage Customer Billing permission is required to merge these agreements.");
  }
}

function createCustomerMerge(db) {
  return async function manageCustomerMerge(request) {
    const { action, companyId: rawCompanyId, primaryCustomerId, duplicateCustomerId } = request.data || {};
    const uid = request.auth?.uid;
    if (!uid) fail("unauthenticated", "Sign in to merge customers.");
    const companyId = documentId(rawCompanyId, "Company");
    const primaryId = documentId(primaryCustomerId, "Customer to keep");
    const duplicateId = documentId(duplicateCustomerId, "Duplicate customer");
    if (primaryId === duplicateId || !["preview", "merge"].includes(action)) {
      fail("invalid-argument", "Choose two different customers to merge.");
    }

    const company = db.collection("companies").doc(companyId);
    const customers = company.collection("customers");
    const archive = company.collection("mergedCustomers").doc(duplicateId);
    const mergeId = `customer_merge_${randomUUID()}`;
    const mergedAt = new Date();
    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, uid, request.auth.token, {
        allowPlatformAdmin: false,
        includeAccessDetails: true,
      });
      requirePermission(actor, "10", "View Customers permission is required to merge customers.");
      requirePermission(actor, "14", "Update Customers permission is required to merge customers.");
      requirePermission(actor, "16", "Delete Customers permission is required to merge customers.");

      const [primaryDoc, duplicateDoc, areaFlag] = await Promise.all([
        tx.get(customers.doc(primaryId)),
        tx.get(customers.doc(duplicateId)),
        tx.get(db.collection("featureFlags").doc("feature_flag_014")),
      ]);
      if (!primaryDoc.exists) fail("not-found", "The customer to keep no longer exists.");

      const primary = { ...primaryDoc.data(), id: primaryId };
      if (areaFlag.get("enabled") === true && !canAccessCustomerArea(primary, actor)) {
        fail("permission-denied", "The customer to keep is outside your customer area access.");
      }

      if (!duplicateDoc.exists) {
        const existing = action === "merge" ? (await tx.get(archive)).data() : null;
        if (existing?.mergedIntoCustomerId === primaryId && existing.mergeResult &&
            (areaFlag.get("enabled") !== true || canAccessCustomerArea(existing, actor))) {
          requireLinkedRecordPermissions(actor, existing.mergeResult.targets);
          return existing.mergeResult;
        }
        fail("not-found", "The duplicate customer no longer exists.");
      }

      const duplicate = { ...duplicateDoc.data(), id: duplicateId };
      if (areaFlag.get("enabled") === true && !canAccessCustomerArea(duplicate, actor)) {
        fail("permission-denied", "The duplicate customer is outside your customer area access.");
      }

      const [{ targets, children }, primaryRelationships] = await Promise.all([
        readReferences(tx, db, company, duplicateDoc),
        tx.get(relationshipQuery(db, companyId, primaryId)),
        assertCustomerBillingResetIdle(db, tx, companyId),
      ]);

      const summary = moveSummary(targets, children);
      requireLinkedRecordPermissions(actor, summary.targets);

      const duplicateRelationships = targets.find(({ target }) => target.collectionName === "customerCompanyRelationships").docs;
      const primaryUsers = homeownerIds(primary, primaryRelationships.docs);
      const duplicateUsers = homeownerIds(duplicate, duplicateRelationships);
      if (primaryUsers.size && duplicateUsers.size &&
          (primaryUsers.size !== duplicateUsers.size || [...duplicateUsers].some(user => !primaryUsers.has(user)))) {
        fail("failed-precondition", "These customers are linked to different homeowner accounts. Review their account links before merging.");
      }

      const childMoves = children.flatMap(({ target, docs }) => docs.map(snapshot => ({
        target,
        snapshot,
        destination: primaryDoc.ref.collection(target.collectionName).doc(snapshot.id),
      })));
      if (childMoves.length) {
        const destinationDocs = await tx.getAll(...childMoves.map(({ destination }) => destination));
        if (destinationDocs.some(doc => doc.exists)) {
          fail("failed-precondition", "Both customers already have a contact, attachment, or history item with the same record ID. Review those records before merging.");
        }
      }

      if (action === "preview") return summary;

      const customerToKeep = { id: primaryId, name: getCustomerDuplicateDisplayName(primary) };
      tx.update(primaryDoc.ref, buildPrimaryCustomerPayload(primary, duplicate, mergeId, mergedAt));

      let writeCount = 3 + childMoves.length * 2;
      for (const { target, docs } of targets) {
        for (const snapshot of docs) {
          tx.update(snapshot.ref, referencePayload(target, snapshot.data(), customerToKeep, duplicateId, mergeId, mergedAt));
        }
        writeCount += docs.length;
      }
      for (const { target, snapshot, destination } of childMoves) {
        tx.create(destination, customerChildPayload(target.collectionName, snapshot, customerToKeep, duplicateId, mergeId, mergedAt));
        tx.delete(snapshot.ref);
      }

      const result = { ...summary, mergeId, writeCount };
      tx.set(archive, {
        ...duplicate,
        mergedIntoCustomerId: primaryId,
        mergedIntoCustomerName: customerToKeep.name,
        mergedCustomerName: getCustomerDuplicateDisplayName(duplicate),
        customerMergeId: mergeId,
        mergedAt,
        mergedByUserId: uid,
        mergeResult: result,
      });
      tx.delete(duplicateDoc.ref);
      return result;
    }, action === "preview" ? { readOnly: true } : undefined);
  };
}

module.exports = { createCustomerMerge };
