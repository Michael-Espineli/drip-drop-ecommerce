const { createHash } = require('node:crypto');
const { can, companyActor, documentId, fail } = require('./companyActor');

const FLAG_ID = 'feature_flag_022';
const levels = ['empty', 'quarter', 'half', 'threeQuarters', 'full', 'unknown'];
const modes = ['off', 'continuous', 'timer'];
const idFor = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

function integer(value, label, min = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > 10000) {
    fail('invalid-argument', `Enter a whole number for ${label} between ${min} and 10,000.`);
  }
  return value;
}

function shortText(value, label, max, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max) {
    fail('invalid-argument', `${label} must be ${required ? 'between 1 and' : 'at most'} ${max} characters.`);
  }
  return result;
}

function option(value, options, label) {
  if (!options.includes(value)) fail('invalid-argument', `Choose a valid ${label}.`);
  return value;
}

function stockCounts(data) {
  return {
    full: integer(data.full, 'full spares'),
    empty: integer(data.empty, 'empties'),
    partial: integer(data.partial, 'partial spares'),
    threshold: integer(data.threshold, 'low-supply threshold'),
  };
}

function checkRevision(record, revision) {
  if (record.revision !== revision) fail('aborted', 'The drum or stock changed. Refresh and check the current counts before trying again.');
}

function inScope(record, equipment) {
  return record?.serviceLocationId === equipment.serviceLocationId &&
    record?.bodyOfWaterId === equipment.bodyOfWaterId &&
    record?.customerId === equipment.customerId;
}

function canUseStop(actor, stop) {
  return can(actor, '244') || Boolean(stop.techId && [actor.uid, actor.user.id].includes(stop.techId));
}

function createChemicalDispensers(db, now = Date.now) {
  return async request => {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in to manage chemical dispensers.');
    const { data = {}, auth } = request;
    const companyId = documentId(data.companyId, 'Company');
    const action = option(data.action, ['get', 'configure', 'adjust', 'observe', 'swap', 'request', 'closeRequest'], 'action');
    const company = db.collection('companies').doc(companyId);
    const dispensers = company.collection('chemicalDispensers');
    const stocks = company.collection('chemicalDrumStocks');
    const connections = company.collection('chemicalDrumConnections');
    const requests = company.collection('chemicalDeliveryRequests');

    return db.runTransaction(async tx => {
      const flag = await tx.get(db.collection('featureFlags').doc(FLAG_ID));
      if (flag.data()?.enabled !== true) fail('failed-precondition', 'Chemical dispenser tracking is disabled.');
      const actor = await companyActor(db, tx, companyId, auth.uid, auth.token, { allowPlatformAdmin: false });
      const stopId = data.stopId ? documentId(data.stopId, 'Service stop') : '';
      const equipmentId = data.equipmentId ? documentId(data.equipmentId, 'Equipment') : '';
      const canEdit = can(actor, '64');
      let stop;
      if (stopId) {
        stop = (await tx.get(company.collection('serviceStops').doc(stopId))).data();
        if (!stop || stop.otherCompany === true || !canUseStop(actor, stop)) {
          fail('permission-denied', 'This service stop is unavailable.');
        }
      } else if (!(canEdit || (action === 'get' && can(actor, '60')))) {
        fail('permission-denied', 'Equipment access or an assigned service stop is required.');
      }
      if (!equipmentId && (!stop || action !== 'get')) fail('invalid-argument', 'Choose the installed equipment.');
      const equipment = equipmentId ? (await tx.get(company.collection('equipment').doc(equipmentId))).data() : null;
      if (equipmentId && (!equipment?.serviceLocationId || !equipment?.bodyOfWaterId || !equipment?.customerId)) {
        fail('failed-precondition', 'This equipment needs a customer, service location, and body of water.');
      }
      if (stop && equipment && (stop.serviceLocationId !== equipment.serviceLocationId || stop.customerId !== equipment.customerId)) {
        fail('permission-denied', 'The equipment is outside this service stop.');
      }
      const serviceLocationId = documentId(stop?.serviceLocationId || equipment?.serviceLocationId, 'Service location');
      const ref = equipmentId ? dispensers.doc(equipmentId) : null;
      const dispenser = ref ? (await tx.get(ref)).data() : null;
      if (dispenser && !inScope(dispenser, equipment)) {
        fail('failed-precondition', 'The dispenser configuration belongs to a previous equipment location.');
      }

      async function details(row) {
        const connectionRef = connections.doc(row.connectionId);
        const [drum, ownHistory, sharedHistory] = await Promise.all([
          tx.get(connectionRef),
          tx.get(dispensers.doc(row.equipmentId).collection('history').orderBy('atMs', 'desc').limit(15)),
          tx.get(connectionRef.collection('history').orderBy('atMs', 'desc').limit(15)),
        ]);
        const connection = drum.data();
        if (!connection) fail('failed-precondition', 'The dispenser has no connected drum record.');
        const stock = (await tx.get(stocks.doc(connection.stockId))).data();
        if (!stock) fail('failed-precondition', 'The connected drum has no site stock record.');
        const requestRecord = stock.openRequestId ? (await tx.get(requests.doc(stock.openRequestId))).data() : null;
        const history = [...ownHistory.docs, ...sharedHistory.docs].map(entry => ({ id: entry.id, ...entry.data() }))
          .sort((a, b) => b.atMs - a.atMs).slice(0, 20);
        return { ...row, connection, stock, openRequest: requestRecord || null, history };
      }

      async function siteDispensers() {
        const result = await tx.get(dispensers.where('serviceLocationId', '==', serviceLocationId).limit(101));
        if (result.size > 100) fail('resource-exhausted', 'This site has more than 100 configured dispensers. Open the equipment record directly.');
        const customerId = equipment?.customerId || stop.customerId;
        return result.docs.map(doc => doc.data()).filter(row => row.customerId === customerId);
      }

      if (action === 'get') {
        if (!equipmentId) {
          const bodyOfWaterId = documentId(data.bodyOfWaterId, 'Body of water');
          const rows = (await siteDispensers()).filter(row => row.bodyOfWaterId === bodyOfWaterId);
          const currentRows = await Promise.all(rows.map(async row => {
            const installed = (await tx.get(company.collection('equipment').doc(row.equipmentId))).data();
            return installed && inScope(row, installed) ? row : null;
          }));
          return { dispensers: await Promise.all(currentRows.filter(Boolean).map(details)) };
        }
        const available = !dispenser && canEdit && !stop
          ? (await siteDispensers()).filter(row => row.equipmentId !== equipmentId)
          : [];
        return {
          dispensers: dispenser ? [await details(dispenser)] : [],
          sharedOptions: available.map(row => ({
            equipmentId: row.equipmentId, equipmentName: row.equipmentName, chemical: row.chemical,
          })),
        };
      }

      if (['configure', 'adjust', 'closeRequest'].includes(action) && (!canEdit || stop)) {
        fail('permission-denied', 'Equipment editing access is required.');
      }
      if (['observe', 'swap'].includes(action) && !stop) {
        fail('failed-precondition', 'Open the assigned service stop to record dispenser activity.');
      }

      const requestId = documentId(data.requestId, 'Operation');
      const opRef = company.collection('chemicalDispenserOperations').doc(idFor(actor.uid, requestId));
      const previous = (await tx.get(opRef)).data();
      if (previous) {
        if (previous.action !== action || previous.equipmentId !== equipmentId || previous.stopId !== stopId) {
          fail('already-exists', 'This operation ID already belongs to another action.');
        }
        return previous.result;
      }
      const atMs = now();
      const audit = { atMs, recordedBy: actor.name, recordedByUid: actor.uid, stopId };
      const result = { saved: true };

      if (action === 'configure') {
        if (dispenser) fail('already-exists', 'This equipment is already configured.');
        const chemical = option(data.chemical, ['chlorine', 'acid', 'other'], 'chemical');
        let connectionId = equipmentId;
        if (data.shareEquipmentId) {
          const shareId = documentId(data.shareEquipmentId, 'Shared dispenser');
          const [sourceSnap, installedSnap] = await Promise.all([
            tx.get(dispensers.doc(shareId)),
            tx.get(company.collection('equipment').doc(shareId)),
          ]);
          const source = sourceSnap.data(), installed = installedSnap.data();
          if (!source || !installed || !inScope(source, installed) || source.serviceLocationId !== serviceLocationId ||
              source.customerId !== equipment.customerId || source.chemical !== chemical) {
            fail('failed-precondition', 'Select a dispenser at this site with the same chemical.');
          }
          const shared = (await tx.get(connections.doc(source.connectionId))).data();
          if (!shared || shared.serviceLocationId !== serviceLocationId) fail('failed-precondition', 'The shared drum is unavailable.');
          connectionId = source.connectionId;
        } else {
          const { capacity } = data;
          if (typeof capacity !== 'number' || !Number.isFinite(capacity) || capacity <= 0 ||
              capacity > 10000 || Number(capacity.toFixed(2)) !== capacity) {
            fail('invalid-argument', 'Enter a drum size in gallons with up to two decimal places.');
          }
          const productId = documentId(data.productId, 'Catalog product');
          const stockId = idFor(serviceLocationId, productId, capacity);
          const stockRef = stocks.doc(stockId);
          const [productSnap, stockSnap, existingConnection] = await Promise.all([
            tx.get(company.collection('settings').doc('genericItems').collection('genericItems').doc(productId)),
            tx.get(stockRef),
            tx.get(connections.doc(connectionId)),
          ]);
          if (existingConnection.exists) fail('failed-precondition', 'This equipment already owns a drum connection.');
          const product = productSnap.data(), savedStock = stockSnap.data();
          if (!product || product.active === false || product.archived || product.mergedIntoProductId) {
            fail('failed-precondition', 'Select an active product from the catalog.');
          }
          if (savedStock && (savedStock.chemical !== chemical || savedStock.full < 1)) {
            fail('failed-precondition', 'The existing stock must match this chemical and have a full spare to connect.');
          }
          const productName = String(product.name || product.commonName || product.specificName || product.description || 'Chemical').slice(0, 150);
          const stock = savedStock
            ? { ...savedStock, full: savedStock.full - 1, connected: savedStock.connected + 1, revision: savedStock.revision + 1 }
            : { ...stockCounts(data), id: stockId, chemical, productId, productName, capacity,
              serviceLocationId, connected: 1, revision: 1, openRequestId: '' };
          const level = option(data.level, levels, 'level');
          tx.set(stockRef, stock);
          tx.set(connections.doc(connectionId), {
            stockId, serviceLocationId, connectedAtMs: savedStock || data.connectedNow === true ? atMs : null, level, levelAtMs: atMs,
            levelBy: actor.name, revision: 1,
          });
          result.stockId = stockId;
        }
        tx.set(ref, {
          equipmentId, equipmentName: String(equipment.name || equipment.model || 'Chemical dispenser').slice(0, 150),
          customerId: equipment.customerId, bodyOfWaterId: equipment.bodyOfWaterId,
          serviceLocationId, chemical, connectionId, setting: null, revision: 1,
        });
      } else {
        if (!dispenser) fail('failed-precondition', 'Configure the dispenser first.');
        const drumRef = connections.doc(dispenser.connectionId);
        const drum = (await tx.get(drumRef)).data();
        if (!drum || drum.serviceLocationId !== serviceLocationId) fail('failed-precondition', 'The connected drum is unavailable.');
        const stockRef = stocks.doc(drum.stockId);
        const stock = (await tx.get(stockRef)).data();
        if (!stock || stock.serviceLocationId !== serviceLocationId) fail('failed-precondition', 'Site stock is unavailable.');

        if (action === 'observe') {
          if (data.level == null && data.mode == null) fail('invalid-argument', 'Record a level or a setting.');
          const level = data.level == null ? null : option(data.level, levels, 'level');
          const mode = data.mode == null ? null : option(data.mode, modes, 'setting');
          if (level !== null) checkRevision(drum, data.connectionRevision);
          if (mode !== null) checkRevision(dispenser, data.dispenserRevision);
          const setting = mode === null ? null : {
            mode, timerValue: mode === 'timer' ? shortText(data.timerValue, 'Timer setting', 50, true) : '',
            timerScale: mode === 'timer' ? shortText(data.timerScale, 'Timer scale', 40) : '',
            atMs, recordedBy: actor.name,
          };
          if (level !== null) {
            tx.set(drumRef, { level, levelAtMs: atMs, levelBy: actor.name, revision: drum.revision + 1 }, { merge: true });
            tx.set(drumRef.collection('history').doc(opRef.id), { ...audit, action: 'level', level });
          }
          if (setting) {
            tx.set(ref, { setting, revision: dispenser.revision + 1 }, { merge: true });
            tx.set(ref.collection('history').doc(opRef.id), { ...audit, action: 'setting', setting, previousSetting: dispenser.setting });
          }
        }

        if (action === 'swap') {
          checkRevision(drum, data.connectionRevision);
          checkRevision(stock, data.stockRevision);
          if (stock.full < 1) fail('failed-precondition', 'Record a full spare before swapping the drum.');
          const disposition = option(data.disposition, ['empty', 'partial'], 'old drum status');
          const level = option(data.level, levels, 'new drum level');
          tx.set(stockRef, {
            full: stock.full - 1, [disposition]: stock[disposition] + 1, revision: stock.revision + 1,
          }, { merge: true });
          tx.set(drumRef, { connectedAtMs: atMs, level, levelAtMs: atMs, levelBy: actor.name, revision: drum.revision + 1 }, { merge: true });
          tx.set(drumRef.collection('history').doc(opRef.id), {
            ...audit, action, disposition, level, previousConnectedAtMs: drum.connectedAtMs,
            durationMs: Number.isFinite(drum.connectedAtMs) ? Math.max(0, atMs - drum.connectedAtMs) : null,
            stockId: drum.stockId,
          });
        }

        if (action === 'adjust') {
          checkRevision(stock, data.stockRevision);
          const counts = stockCounts(data);
          const reason = shortText(data.reason, 'Adjustment reason', 240, true);
          tx.set(stockRef, { ...counts, revision: stock.revision + 1 }, { merge: true });
          tx.set(stockRef.collection('history').doc(opRef.id), { ...audit, action, reason, counts, previous: stockCounts(stock) });
        }

        if (action === 'request') {
          const quantity = integer(data.quantity, 'requested drums', 1);
          const note = shortText(data.note, 'Request note', 240);
          if (stock.openRequestId) {
            result.deliveryRequestId = stock.openRequestId;
          } else {
            const message = `${actor.name} requested ${quantity} × ${stock.capacity} gal ${stock.productName}.`;
            const title = 'Chemical delivery requested';
            tx.set(requests.doc(opRef.id), {
              ...audit, id: opRef.id, equipmentId, customerId: dispenser.customerId, serviceLocationId,
              stockId: stock.id, productId: stock.productId, quantity, note, status: 'requested',
            });
            tx.set(stockRef, { openRequestId: opRef.id, revision: stock.revision + 1 }, { merge: true });
            tx.set(company.collection('alerts').doc(`chemical_delivery_${opRef.id}`), {
              companyId, source: 'chemicalDelivery', sourceId: opRef.id,
              title, name: title, message, description: message, status: 'unread', read: false, managementOnly: true,
              relatedEntity: {
                type: 'equipment', id: equipmentId, companyId, label: dispenser.equipmentName,
                webPath: `/company/equipment/detail/${encodeURIComponent(equipmentId)}`,
              },
              createdAt: new Date(atMs),
            });
            result.deliveryRequestId = opRef.id;
          }
        }

        if (action === 'closeRequest') {
          const deliveryId = documentId(data.deliveryRequestId, 'Delivery request');
          if (stock.openRequestId !== deliveryId) fail('aborted', 'The open delivery request has changed.');
          const requestRef = requests.doc(deliveryId);
          const alertRef = company.collection('alerts').doc(`chemical_delivery_${deliveryId}`);
          const [requestSnap, alertSnap] = await Promise.all([tx.get(requestRef), tx.get(alertRef)]);
          const openRequest = requestSnap.data();
          if (!openRequest || openRequest.stockId !== stock.id || openRequest.status !== 'requested') fail('failed-precondition', 'Review dispatched deliveries from the Deliveries queue.');
          const reason = shortText(data.reason, 'Close reason', 240, true);
          tx.set(requestRef, { status: 'closed', closedAtMs: atMs, closedBy: actor.uid, closeReason: reason }, { merge: true });
          tx.set(stockRef, { openRequestId: '', revision: stock.revision + 1 }, { merge: true });
          if (alertSnap.exists) tx.set(alertRef, { status: 'archived', read: true, updatedAt: new Date(atMs) }, { merge: true });
        }
      }

      tx.set(opRef, { ...audit, action, equipmentId, result });
      return result;
    });
  };
}

module.exports = { createChemicalDispensers };
