const { active, companyActor, key } = require('./companyActor');
const { canAccessCustomerArea } = require('./customerAreaAccess');

const alertId = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 500 && value !== '.' && value !== '..' && !value.includes('/') ? value : '';
const activeAlertMember = data => active(data) && data.deleted !== true && data.isDeleted !== true &&
  ![data.status, data.userStatus, data.companyUserStatus, data.accessStatus, data.userAccessStatus]
    .some(status => key(status) === 'disabled');
const includesUser = (chat, uid) => Array.isArray(chat?.participantIds) && chat.participantIds.includes(uid);
const linkedCompanyId = alert => [alert.recipientCompanyId, alert.companyId, alert.relatedEntity?.companyId,
  alert.share?.companyId, alert.createdByCompanyId].map(alertId).find(Boolean) || '';

const records = {
  customer: ['customers', '10', true],
  servicelocation: ['serviceLocations', '40', true],
  bodyofwater: ['bodiesOfWater', '50', true],
  equipment: ['equipment', '60', true],
  job: ['workOrders', '20', true],
  repairrequest: ['repairRequests', '30', true],
  servicerequest: ['homeownerServiceRequests', '610', true, true],
  servicestop: ['serviceStops', '240', true],
  recurringservicestop: ['recurringServiceStop', '240', true],
  estimate: ['salesAgreements', '620', true, true],
  serviceagreement: ['salesAgreements', '430', true, true],
  invoice: ['salesInvoices', '400', true, true],
  purchase: ['purchasedItems', '100'],
  shoppinglistitem: ['shoppingList', '100'],
  databaseitem: ['settings/dataBase/dataBase', '850'],
  receipt: ['receipts', '100'],
  vendor: ['settings/vendors/vendor', '600'],
  companyuser: ['companyUsers', '260'],
  todo: ['todoItems', '312'],
};

function alertRecord(alert, type = alert.relatedEntity?.type || alert.share?.type, idOverride) {
  let [collection, permission, regional, root] = records[key(type)] || [];
  const collectionPath = String(alert.relatedEntity?.collectionPath || alert.share?.collectionPath || '');
  if (collection === 'repairRequests' && collectionPath === 'homeownerRepairRequests') {
    collection = 'homeownerRepairRequests';
    root = true;
  } else if (collection === 'shoppingList' && collectionPath.endsWith('/shoppingListItems')) {
    collection = 'shoppingListItems';
  } else if (collection === 'settings/vendors/vendor' && collectionPath.endsWith('/settings/venders/vender')) {
    collection = 'settings/venders/vender';
  }
  const id = alertId(idOverride || alert.relatedEntity?.id || alert.share?.recordId || alert.itemId);
  return { collection, permission, regional, root, id };
}

function canReadCompanyChat(actor, chat) {
  return chat && [chat.companyId, chat.receiverCompanyId, chat.senderCompanyId].includes(actor.companyId) &&
    (includesUser(chat, actor.uid) || actor.permissions.includes('300'));
}

function hasAlertPermission(actor, id) {
  return actor.admin || actor.permissions.includes(id) ||
    (id === '400' && actor.permissions.includes('404')) ||
    (id === '312' && (actor.permissions.includes('310') ||
      (actor.role && actor.role.workspacePermissionsConfigured !== true)));
}

function companyPolicy(alert) {
  switch (alert.source) {
    case 'salesAgreements': {
      const record = alertRecord(alert, key(alert.category) === 'estimate' || key(alert.relatedEntity?.type) === 'estimate'
        ? 'estimate' : 'serviceAgreement', alert.sourceId);
      return { category: 'salesAcceptances', record, permissions: [record.permission, '404'] };
    }
    case 'repairRequests':
      return { category: 'repairRequests', record: alertRecord(alert, 'repairRequest', alert.sourceId), permissions: ['30'] };
    case 'homeownerRepairRequests':
      return { category: 'repairRequests', record: { collection: 'homeownerRepairRequests', id: alertId(alert.sourceId), root: true, regional: true }, permissions: ['30'] };
    case 'murdockHqEmail':
      return { category: 'leads', record: alertRecord(alert, 'serviceRequest', alert.sourceId), permissions: ['610'] };
    case 'emailAlphaReceipts':
      return { category: 'receiptReview', permissions: ['100'] };
    case 'emailQuickBooksEstimates':
    case 'quickBooksSandbox':
      return { category: 'quickBooksApprovals', permissions: ['410'], record: { ...alertRecord(alert, 'job'), regional: true } };
    case 'monthlyBillingReview':
      return { category: 'billingReview', permissions: ['404'] };
    case 'chemicalInvoiceReview':
      return { category: 'billingReview', permissions: ['404'], record: alertRecord(alert, 'invoice', alert.sourceId) };
    case 'chemicalDelivery':
      return alert.relatedEntity?.type === 'equipment'
        ? { category: 'chemicalDeliveries', permissions: ['64', '244'], record: alertRecord(alert, 'equipment') }
        : { category: 'chemicalDeliveries', permissions: ['404'], record: alertRecord(alert, 'customer', alert.customerId) };
    case 'universalEquipmentSuggestions':
      return { category: 'equipmentMatches', permissions: ['64'], record: { collection: 'universalEquipmentSuggestions',
        id: alertId(alert.sourceId), root: true, regional: true } };
    case 'workOffer':
      return { category: 'workOffers', permissions: ['324', '332'] };
    case 'payChangeRequest':
      return { category: 'payrollRequests', permissions: ['424'] };
    case 'completedStopServiceSetup':
      return { category: 'serviceSetupReview', adminOnly: true, record: alertRecord(alert, 'serviceStop', alert.sourceId) };
    case 'legacyContract':
      return { category: 'contracts', permissions: ['600'] };
    case 'chat':
      return { category: 'companyMessages' };
    case 'alerts':
      return alert.manualAudienceConfigured || alert.targetScope === 'specific' ? {} : { adminOnly: true };
    default:
      if (key(alert.category) === 'receivedlaborcontracts') return { category: 'contracts', permissions: ['260'] };
      return { category: 'other', adminOnly: true };
  }
}

function createAlertAudience(db, get = ref => ref.get()) {
  const companyActors = new Map();
  const reads = new Map();
  const read = path => {
    if (!reads.has(path)) reads.set(path, get(db.doc(path)).then(snapshot => snapshot.data()));
    return reads.get(path);
  };
  const actorFor = (companyId, uid) => {
    const cacheKey = JSON.stringify([companyId, uid]);
    if (!companyActors.has(cacheKey)) {
      companyActors.set(cacheKey, companyActor(db, { get }, companyId, uid, {}, {
        allowPlatformAdmin: false, includeAccessDetails: true,
      }).then(async actor => {
        if (actor.company.ownerId === uid) return actor;
        if (!activeAlertMember(actor.access) || !activeAlertMember(actor.user)) return null;
        const rosterId = alertId(actor.access.companyUserDocId || actor.access.companyUserId);
        const roster = rosterId && await read(`companies/${companyId}/companyUsers/${rosterId}`);
        return roster && !activeAlertMember(roster) ? null : actor;
      }).catch(error => {
        if (['permission-denied', 'invalid-argument'].includes(error.code)) return null;
        throw error;
      }));
    }
    return companyActors.get(cacheKey);
  };

  async function customerFor(companyId, record) {
    const base = `companies/${companyId}`;
    if (!record?.collection || !record.id) return null;
    const data = await read(`${record.root ? record.collection : base + '/' + record.collection}/${record.id}`);
    if (!data || (record.root && data.companyId !== companyId)) return null;
    if (record.collection === 'customers') return data;
    const equipmentId = record.collection === 'universalEquipmentSuggestions' ? alertId(data.equipmentId) : '';
    const detail = equipmentId ? await read(`${base}/equipment/${equipmentId}`) : data;
    const locationId = alertId(detail?.serviceLocationId || detail?.locationId);
    const location = locationId ? await read(`${base}/serviceLocations/${locationId}`) : null;
    const customerId = alertId(detail?.customerId || detail?.linkedCompanyCustomerId || location?.customerId);
    return customerId ? read(`${base}/customers/${customerId}`) : null;
  }

  async function inCustomerArea(actor, record) {
    if (!record?.regional || actor.company.ownerId === actor.uid || canAccessCustomerArea({}, actor)) return true;
    const enabled = (await read('featureFlags/feature_flag_014'))?.enabled === true;
    if (!enabled) return true;
    const customer = await customerFor(actor.companyId, record);
    return Boolean(customer && canAccessCustomerArea(customer, actor));
  }

  const messagingEnabled = async () => (await read('featureFlags/feature_flag_001'))?.enabled === true;

  async function receivesCategory(actor, category) {
    if (!category) return true;
    const role = actor.role || (actor.uid === actor.company.ownerId && await read(`companies/${actor.companyId}/roles/1`));
    return role?.mutedAlertCategories?.[category] !== true;
  }

  function namedRecipients(alert) {
    return new Set([...(Array.isArray(alert.recipientUserIds) ? alert.recipientUserIds : []),
      alert.recipientUserId, alert.assignedToUserId].map(alertId).filter(Boolean));
  }

  async function canReadTodo(actor, record) {
    if (!record.id) return false;
    const base = `companies/${actor.companyId}`;
    const todo = await read(`${base}/todoItems/${record.id}`);
    if (!todo) return false;
    const ids = [actor.uid, actor.user.id, actor.access.companyUserId, actor.access.companyUserDocId].filter(Boolean);
    if (ids.includes(todo.assignedToUserId) || todo.assignedByUserId === actor.uid) return true;
    const boardId = todo.boardShared === true && alertId(todo.boardId);
    const board = boardId && await read(`${base}/todoBoards/${boardId}`);
    return Boolean(board && ['memberUserIds', 'memberCompanyUserDocIds', 'boardMemberUserIds',
      'boardMemberCompanyUserDocIds', 'boardMemberCompanyUserIds'].some(field =>
      Array.isArray(board[field]) && board[field].some(id => ids.includes(id))));
  }

  async function canReadLinkedRecord(actor, record) {
    if (!record?.id || !record.collection || !hasAlertPermission(actor, record.permission)) return false;
    if (record.collection === 'todoItems') return canReadTodo(actor, record);
    const base = record.root ? record.collection : `companies/${actor.companyId}/${record.collection}`;
    const data = await read(`${base}/${record.id}`);
    return Boolean(data && (!record.root || data.companyId === actor.companyId) && await inCustomerArea(actor, record));
  }

  async function forCompany(companyId, uid, alert) {
    const actor = await actorFor(companyId, uid);
    if (!actor || [alert.companyId, alert.recipientCompanyId, alert.relatedEntity?.companyId, alert.share?.companyId]
      .map(alertId).some(id => id && id !== companyId)) return false;

    const targets = namedRecipients(alert);
    if ((targets.size || key(alert.targetScope) === 'specific') && !targets.has(uid)) return false;
    if (key(alert.targetScope) === 'role' &&
      (!actor.role || !alertId(alert.recipientRoleId) || actor.access.roleId !== alert.recipientRoleId)) return false;

    const policy = companyPolicy(alert);
    if (!await receivesCategory(actor, policy.category)) return false;

    if (alert.source === 'chat') {
      const id = alertId(alert.chatId);
      return Boolean(id && await messagingEnabled() && canReadCompanyChat(actor, await read(`chats/${id}`)));
    }

    if (alert.source === 'todoList' || alert.type === 'todo_reminder') return false;
    if (alert.source === 'alerts' && alert.relatedEntity) return canReadLinkedRecord(actor, alertRecord(alert));
    if (policy.permissions && !policy.permissions.some(permission => hasAlertPermission(actor, permission))) return false;
    if ((policy.adminOnly || (alert.managementOnly && !policy.permissions)) && !actor.admin) return false;
    return inCustomerArea(actor, policy.record || policy);
  }

  async function forPersonal(uid, alert) {
    const targets = namedRecipients(alert);
    if (targets.size && !targets.has(uid)) return false;
    const companyId = linkedCompanyId(alert);
    if (alert.source === 'chat') {
      const id = alertId(alert.chatId);
      const chat = id && await messagingEnabled() && await read(`chats/${id}`);
      return includesUser(chat, uid);
    }
    if (isSharedAlertCopy(alert) || ['alerts', 'repairRequestUpdates', 'workOffer', 'payChangeRequest'].includes(alert.source)) {
      const actor = companyId && await actorFor(companyId, uid);
      if (!actor) return false;
      switch (alert.source) {
        case 'alerts':
          return forCompany(companyId, uid, alert);
        case 'repairRequestUpdates': {
          const companyAlertRecord = alertRecord(alert, 'repairRequest');
          const areaAllowed = await inCustomerArea(actor, companyAlertRecord);
          if (!areaAllowed) return false;
          // The submitter can receive a status-only update even without the repair queue grant.
          return hasAlertPermission(actor, '30') || !alert.relatedEntity?.label?.startsWith('Repair request for ');
        }
        case 'payChangeRequest':
          return String(alert.route || '').startsWith('/company/my-pay') ||
            (hasAlertPermission(actor, '424') && await receivesCategory(actor, 'payrollRequests'));
        case 'workOffer':
          return true; // These copies are addressed to the owner or offer creator by the workflow.
        default:
          return forCompany(companyId, uid, alert);
      }
    }
    return true; // Homeowner and other personal alerts are scoped to the authenticated inbox owner.
  }

  async function recipients(companyId, alert) {
    const base = `companies/${companyId}`;
    const company = await read(base);
    if (!company) return [];
    const candidates = namedRecipients(alert);
    if (!candidates.size && key(alert.targetScope) !== 'specific') {
      const roster = await get(db.collection(`${base}/companyUsers`));
      for (const member of roster.docs) {
        const data = member.data();
        const uid = alertId(data.userId || data.uid || data.authUserId || member.id);
        if (uid && activeAlertMember(data)) {
          candidates.add(uid);
        }
      }
      if (alertId(company.ownerId)) candidates.add(company.ownerId);
    }

    const allowed = [];
    const uids = [...candidates];
    for (let offset = 0; offset < uids.length; offset += 25) {
      const results = await Promise.all(uids.slice(offset, offset + 25).map(async uid =>
        await forCompany(companyId, uid, alert) ? uid : null));
      allowed.push(...results.filter(Boolean));
    }
    return allowed;
  }

  return { actorFor, forCompany, forPersonal, recipients, inCustomerArea, canReadLinkedRecord };
}

function isSharedAlertCopy(alert) {
  return Boolean(alert.notificationGroupId && ['repairRequests', 'salesAgreements'].includes(alert.source));
}

module.exports = { alertId, alertRecord, createAlertAudience, isSharedAlertCopy, linkedCompanyId };
