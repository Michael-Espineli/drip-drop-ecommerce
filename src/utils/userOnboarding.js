import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "./config";

export const USER_ONBOARDING_MATRIX_PATH = "/company/companyUsers/onboarding-matrix";

const defaultOnboardingTemplateItems = [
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

export const onboardingTemplateItemsRef = (companyId) => (
  collection(db, "companies", companyId, "settings", "onboardingChecklist", "items")
);

export async function loadEditableOnboardingTemplate(companyId) {
  const template = onboardingTemplateItemsRef(companyId);
  const settings = await getDocFromServer(template.parent);
  if (settings.data()?.templateInitialized === true) return readOnboardingTemplate(await getDocsFromServer(template));

  const savedItems = await getDocsFromServer(template);
  await runTransaction(db, async (transaction) => {
    const currentSettings = await transaction.get(template.parent);
    if (currentSettings.data()?.templateInitialized === true) return;

    if (savedItems.empty) {
      for (const item of defaultOnboardingTemplateItems) {
        transaction.set(doc(template, item.id), {
          ...item,
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    transaction.set(template.parent, { templateInitialized: true }, { merge: true });
  });

  return readOnboardingTemplate(await getDocsFromServer(template));
}

export const companyUserOnboardingItemsRef = (companyId, companyUserId) => (
  collection(db, "companies", companyId, "companyUsers", companyUserId, "onboardingChecklist")
);

export const normalizeOnboardingTemplateItem = (item = {}, fallbackOrder = 0) => ({
  id: item.id || "",
  name: String(item.name || "").trim(),
  description: String(item.description || "").trim(),
  sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : fallbackOrder,
  active: item.active !== false,
});

export const sortOnboardingItems = (items) => (
  [...items].sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name))
);

export const readOnboardingTemplate = (snapshot) => sortOnboardingItems(
  snapshot.docs.map((item, index) => normalizeOnboardingTemplateItem({ ...item.data(), id: item.id }, index * 10))
);

export const activeOnboardingTemplateItems = (template) => (
  (template || []).filter((item) => item.active !== false && item.name)
);

export const readUserOnboardingChecklist = (snapshot) => sortOnboardingItems(
  snapshot.docs.map((item, index) => {
    const data = item.data();
    return { ...data, ...normalizeOnboardingTemplateItem({ ...data, id: item.id }, index * 10) };
  })
);
