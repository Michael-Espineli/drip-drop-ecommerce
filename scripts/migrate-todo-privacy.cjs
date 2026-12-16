const { parseArgs } = require('node:util');

const cleanId = value => typeof value === 'string' ? value.trim() : '';

function todoPrivacyPatch(data, boardIds, userIds) {
  if (typeof data.boardShared === 'boolean') return null;

  const linkedUserId = [data.assignedToUserId, data.assignedToCompanyUserDocId, data.assignedTechId, data.techId]
    .map(cleanId).find(Boolean) || '';
  const creator = [data.createdByUserId, data.createdById, data.createdByUid, data.creatorId]
    .map(cleanId).find(Boolean) || '';
  const assignee = userIds.get(linkedUserId) || linkedUserId;
  const assigner = userIds.get(creator) || creator;
  const scope = data.scope || data.assignmentType;
  const boardId = cleanId(data.boardId);
  const boardShared = !assignee && scope !== 'me' && scope !== 'specific' && boardIds.has(boardId);
  const owner = boardShared ? '' : assignee || assigner;

  return {
    boardShared,
    boardId,
    assignedToUserId: owner,
    assignedByUserId: boardShared ? '' : assigner,
    ...(boardShared ? {} : {
      boardName: '', memberUserIds: [], memberCompanyUserDocIds: [],
      boardMemberUserIds: [], boardMemberCompanyUserDocIds: [], boardMemberCompanyUserIds: [], boardMemberNames: [],
    }),
    scope: boardShared ? 'team' : owner && owner === assigner ? 'me' : 'specific',
    assignmentType: boardShared ? 'team' : owner && owner === assigner ? 'me' : 'specific',
    ...(data.assignedTechId !== undefined ? { assignedTechId: owner } : {}),
    ...(data.techId !== undefined ? { techId: owner } : {}),
    ...(data.assignedToCompanyUserDocId && userIds.get(data.assignedToCompanyUserDocId) !== owner
      ? { assignedToCompanyUserDocId: '' } : {}),
  };
}

function isLegacyTodoAlert(data) {
  return data.source === 'todoList' || data.type === 'todo_reminder';
}

async function migrateCompany(company, { apply }) {
  const alerts = company.collection('alerts');
  const [boardDocs, userDocs, todoDocs, alertsBySource, alertsByType] = await Promise.all([
    company.collection('todoBoards').select().get(),
    company.collection('companyUsers').select('userId').get(),
    company.collection('todoItems').get(),
    alerts.where('source', '==', 'todoList').get(),
    alerts.where('type', '==', 'todo_reminder').get(),
  ]);
  const boardIds = new Set(boardDocs.docs.map(doc => doc.id));
  const userIds = new Map(userDocs.docs.map(doc => [doc.id, cleanId(doc.data().userId)]));
  const alertDocs = [...new Map([...alertsBySource.docs, ...alertsByType.docs].map(doc => [doc.id, doc])).values()];
  const counts = { private: 0, shared: 0, missingAssignee: 0, publicReminders: alertDocs.length };
  const backups = company.firestore.collection('todoPrivacyMigrationBackups').doc(company.id);

  const backUpOriginal = (transaction, snapshot) => transaction.create(
    backups.collection(snapshot.ref.parent.id).doc(snapshot.id),
    { sourcePath: snapshot.ref.path, sourceUpdateTime: snapshot.updateTime, original: snapshot.data() },
  );

  for (const doc of todoDocs.docs) {
    const patch = todoPrivacyPatch(doc.data(), boardIds, userIds);
    if (!patch) continue;
    if (patch.boardShared) counts.shared++;
    else if (patch.assignedToUserId) counts.private++;
    else counts.missingAssignee++;
    if (apply) {
      await company.firestore.runTransaction(async tx => {
        const current = await tx.get(doc.ref);
        if (!current.exists) return;
        const update = todoPrivacyPatch(current.data(), boardIds, userIds);
        if (update) {
          backUpOriginal(tx, current);
          tx.update(doc.ref, update);
        }
      });
    }
  }
  if (apply) {
    for (const doc of alertDocs) {
      await company.firestore.runTransaction(async tx => {
        const current = await tx.get(doc.ref);
        if (!current.exists || !isLegacyTodoAlert(current.data())) return;
        backUpOriginal(tx, current);
        tx.set(doc.ref, {
          id: doc.id,
          companyId: company.id,
          title: 'Todo reminder archived',
          name: 'Todo reminder archived',
          type: 'archived_todo_reminder',
          status: 'archived',
          read: true,
          hasItem: false,
          ...(current.data().createdAt ? { createdAt: current.data().createdAt } : {}),
        });
      });
    }
  }
  return counts;
}

async function main() {
  const { values } = parseArgs({ options: {
    project: { type: 'string' }, company: { type: 'string' }, all: { type: 'boolean' }, apply: { type: 'boolean' },
  } });
  if (!values.project || Boolean(values.company) === Boolean(values.all) || values.company?.includes('/')) {
    throw new Error('Use --project PROJECT_ID with either --company COMPANY_ID or --all. Add --apply to write changes.');
  }
  if (process.env.FIRESTORE_EMULATOR_HOST && !values.project.startsWith('demo-')) {
    throw new Error('Use a demo project ID for emulator runs.');
  }
  const admin = require('../functions/node_modules/firebase-admin');
  const app = admin.initializeApp({ projectId: values.project });
  try {
    const companies = app.firestore().collection('companies');
    const targets = values.all ? await companies.listDocuments() : [companies.doc(values.company)];
    for (const company of targets) {
      if (!(await company.get()).exists) throw new Error(`Company ${company.id} does not exist.`);
      console.log(JSON.stringify({ companyId: company.id, mode: values.apply ? 'apply' : 'dry-run', ...await migrateCompany(company, values) }));
    }
  } finally {
    await app.delete();
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { migrateCompany, todoPrivacyPatch };
