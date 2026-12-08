const DEFAULT_ONBOARDING_CHECKLIST_ITEMS = [
  {
    id: "default_invite_access",
    name: "Confirm company access",
    description: "Verify the user accepted the invite and can access the selected company.",
    sortOrder: 10,
  },
  {
    id: "default_profile",
    name: "Complete profile",
    description: "Confirm name, email, phone, photo, and basic profile details are filled in.",
    sortOrder: 20,
  },
  {
    id: "default_role_permissions",
    name: "Review role and permissions",
    description: "Assign the correct company role and confirm the user has the access they need.",
    sortOrder: 30,
  },
  {
    id: "default_payroll",
    name: "Review payroll setup",
    description: "Confirm worker type, rate sheet, payroll settings, and any required tax paperwork.",
    sortOrder: 40,
  },
  {
    id: "default_field_training",
    name: "Complete field orientation",
    description: "Review route workflow, service stop expectations, photos, notes, safety, and chemical handling.",
    sortOrder: 50,
  },
];
const onboardingTemplateRef = (firestore, companyId) => (
  firestore.collection("companies").doc(companyId).collection("settings").doc("onboardingChecklist")
);

const companyUserOnboardingItemsRef = (firestore, companyId, companyUserId) => (
  firestore.collection("companies").doc(companyId).collection("companyUsers").doc(companyUserId).collection("onboardingChecklist")
);

function writeNewCompanyOnboardingTemplate(writer, firestore, companyId, now, includeDefaults) {
  const settings = onboardingTemplateRef(firestore, companyId);
  if (includeDefaults) {
    for (const item of DEFAULT_ONBOARDING_CHECKLIST_ITEMS) {
      writer.set(settings.collection("items").doc(item.id), { ...item, active: true, createdAt: now, updatedAt: now });
    }
  }
  writer.set(settings, { templateInitialized: true }, { merge: true });
}

async function ensureCompanyOnboardingChecklistTemplates({ firestore, companyId, now }) {
  const settings = onboardingTemplateRef(firestore, companyId);
  const template = settings.collection("items");

  // The marker outlives the item documents so a deliberately empty template stays empty.
  await firestore.runTransaction(async (transaction) => {
    const metadata = await transaction.get(settings);
    if (metadata.data()?.templateInitialized === true) return;

    const existing = await transaction.get(template.limit(1));
    writeNewCompanyOnboardingTemplate(transaction, firestore, companyId, now, existing.empty);
  });
}

const copyOnboardingChecklistToCompanyUser = async ({
  firestore,
  companyId,
  companyUserId,
  batch,
  now,
  actorUserId,
}) => {
  if (!firestore || !companyId || !companyUserId || !batch) return 0;

  await ensureCompanyOnboardingChecklistTemplates({ firestore, companyId, now });

  const [templateSnap, existingUserItemsSnap] = await Promise.all([
    onboardingTemplateRef(firestore, companyId).collection("items").get(),
    companyUserOnboardingItemsRef(firestore, companyId, companyUserId).get(),
  ]);
  const existingTemplateIds = new Set(
    existingUserItemsSnap.docs
      .map((itemDoc) => {
        const item = itemDoc.data() || {};
        return item.templateItemId || item.id || itemDoc.id;
      })
      .filter(Boolean)
  );
  const userItemsRef = companyUserOnboardingItemsRef(firestore, companyId, companyUserId);
  let copiedCount = 0;

  templateSnap.docs.forEach((templateDoc) => {
    const template = templateDoc.data() || {};
    const name = String(template.name || "").trim();
    if (!name || template.active === false || existingTemplateIds.has(templateDoc.id)) return;

    const userItem = {
      id: templateDoc.id,
      templateItemId: templateDoc.id,
      name,
      description: String(template.description || "").trim(),
      sortOrder: Number(template.sortOrder || 0),
      isComplete: false,
      dateCompleted: null,
      completedAt: null,
      completedByUserId: "",
      completedByName: "",
      companyId,
      companyUserId,
      copiedFromTemplate: true,
      createdAt: now,
      createdByUserId: actorUserId || "",
      updatedAt: now,
      updatedByUserId: actorUserId || "",
    };

    batch.set(userItemsRef.doc(templateDoc.id), userItem, { merge: true });
    existingTemplateIds.add(templateDoc.id);
    copiedCount += 1;
  });

  return copiedCount;
};

module.exports = { writeNewCompanyOnboardingTemplate, ensureCompanyOnboardingChecklistTemplates, copyOnboardingChecklistToCompanyUser };
