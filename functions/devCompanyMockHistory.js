const jobStages = [
  ['Draft', 'Draft'], ['Estimate Pending', 'Estimate'], ['Unscheduled', 'Accepted'], ['Scheduled', 'Accepted'],
  ['In Progress', 'In Progress'], ['Waiting for Parts', 'In Progress'], ['Finished', 'Accepted'], ['Finished', 'Invoiced'],
  ['Finished', 'Paid'], ['Finished', 'Comped'], ['Finished', 'Customer Resolved'], ['Canceled', 'Canceled'],
  ['Canceled', 'Expired'], ['Canceled', 'Rejected'],
];

function addJobInvoice({ add, link, jobId, invoiceId, stamp, day, offset, service, paid }) {
  const date = day(offset, 13);
  const total = service.unitAmountCents;
  add('salesInvoices', invoiceId, {
    ...link, jobId, sourceJobId: jobId, invoiceNumber: `DEMO-JOB-${stamp}`, type: 'oneTime',
    status: paid ? 'paid' : 'open', currency: 'usd', deliveryMethod: 'none', receiptsEnabled: false,
    lineItems: [{ id: 'service', catalogItemId: service.id, name: service.name, type: 'service', quantity: 1,
      unitAmountCents: total, totalAmountCents: total, taxable: false }],
    subtotalAmountCents: total, taxAmountCents: 0, totalAmountCents: total,
    amountPaidCents: paid ? total : 0, amountDueCents: paid ? 0 : total,
    createdAt: date, updatedAt: date, dueDate: day(offset + 14), ...(paid ? { paidAt: date } : {}),
  });
  if (paid) add('salesPayments', `${jobId}_payment`, {
    ...link, invoiceId, currency: 'usd', amountCents: total, netAmountCents: total, status: 'posted', grossPosted: true,
    source: 'manual', method: 'check', referenceNumber: `DEMO-JOB-${stamp}`, receiptsEnabled: false, createdAt: date, receivedAt: date,
  });
}

function addMockWorkdayHistory({ add, nested, prefix, company, households, staff, catalog, day, offset, stamp, weekday }) {
  const date = day(offset, 8);
  const calendarDay = Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6))) / 86400000;
  const workday = Math.floor((calendarDay + 3) / 7) * 5 + weekday;
  const { site, link, address, index } = households[workday % households.length];
  const { id: techId, name: techName } = staff[workday % staff.length];
  const [operationStatus, billingStatus] = jobStages[workday % jobStages.length];
  const service = catalog.services[1 + workday % (catalog.services.length - 1)];
  const jobId = `${prefix}_dated_job_${stamp}`;
  const internalId = `DEMO-JOB-${stamp}`;
  const equipmentId = `${prefix}_filter_${index}`;
  const finished = operationStatus === 'Finished';
  const hasVisit = !['Draft', 'Estimate Pending', 'Unscheduled', 'Canceled'].includes(operationStatus);
  const stopId = `${jobId}_visit`;
  const invoiceId = ['Invoiced', 'Paid'].includes(billingStatus) ? `${jobId}_invoice` : '';
  const hasMaterials = hasVisit || operationStatus === 'Unscheduled';
  const shoppingStatus = finished ? 'Installed' : operationStatus === 'In Progress' ? 'Purchased' : 'Need to Purchase';
  const shoppingId = `${prefix}_dated_shopping_${stamp}`;
  const receiptId = `${prefix}_dated_receipt_${stamp}`;
  const invoiceNum = `DEMO-RECEIPT-${stamp}`;
  const linkedPurchase = shoppingStatus !== 'Need to Purchase';
  const purchaseIds = [];
  let subtotal = 0;
  const lines = [catalog.products[workday % catalog.products.length], catalog.products[(workday + 2) % catalog.products.length]];
  const { id: vendorId, name: vendorName } = catalog.vendors[workday % catalog.vendors.length];
  for (const [lineIndex, product] of lines.entries()) {
    const id = `${receiptId}_line_${lineIndex + 1}`;
    const quantity = lineIndex === 0 ? 1 : 3;
    const associated = lineIndex === 0 && linkedPurchase;
    purchaseIds.push(id);
    subtotal += product.cost * quantity;
    nested('purchasedItems', id, {
      receiptId, invoiceNum, date, techId, techName, venderId: vendorId, vendorId, venderName: vendorName, vendorName,
      itemId: product.id, productId: product.id, genericItemId: product.id, name: product.name, category: product.category,
      price: product.cost, quantityString: String(quantity), receiptLineTotalCents: product.cost * quantity, sku: product.sku,
      billable: false, invoiced: false, returned: false, status: 'Non-billable', notes: 'Demo supply purchase.',
      customerId: associated ? site.customerId : '', customerName: associated ? site.customerName : '',
      jobId: associated ? jobId : '', workOrderId: associated ? jobId : '', assignedToJob: associated,
      billingOwner: associated ? 'job' : 'purchasedItem', assignmentStatus: associated ? 'assignedToJob' : 'unassigned',
      ...(associated ? { shoppingListItemId: shoppingId, sourceShoppingListItemId: shoppingId } : {}),
    });
  }
  const tax = Math.round(subtotal * 0.08);
  nested('receipts', receiptId, {
    invoiceNum, date, storeId: vendorId, storeName: vendorName, rawVendorName: vendorName, techId, techName, tech: techName,
    cost: subtotal, tax, costAfterTax: subtotal + tax, purchasedItemIds: purchaseIds, numberOfItems: purchaseIds.length,
    notes: 'Demo receipt for route and repair supplies.', pdfUrlList: [],
  });

  const product = linkedPurchase ? lines[0] : catalog.products[(workday + 1) % catalog.products.length];
  const openShopping = shoppingStatus !== 'Installed';
  nested('shoppingList', shoppingId, {
    ...(hasMaterials ? { ...site, jobId, workOrderId: jobId, jobInternalId: internalId } : { userId: techId, userName: techName }),
    category: hasMaterials ? 'Job' : 'Personal', subCategory: 'Product', status: shoppingStatus,
    productId: product.id, genericItemId: product.id, productName: product.name, name: product.name,
    description: hasMaterials ? `Supplies for ${service.name.toLowerCase()}.` : 'Stock the service van.',
    purchaserId: techId, purchaserName: techName, assignedTechId: techId, assignedTechName: techName, assignedTechIds: [techId],
    quantity: '1', quantityString: '1', price: product.cost, date, createdAt: date, updatedAt: date, actionDate: date,
    billable: false, invoiced: false, needsAction: openShopping, shoppingListActive: openShopping,
    ...(linkedPurchase ? { datePurchased: date, purchasedItem: purchaseIds[0], purchasedItemId: purchaseIds[0] } : {}),
    ...(finished ? { installedAt: day(offset, 10), installedQuantity: 1 } : {}),
  });

  nested('workOrders', jobId, {
    ...site, internalId, name: service.name, type: 'Maintenance', description: service.description,
    operationStatus, billingStatus, equipmentId, equipmentIds: [equipmentId], issuePriorityLevel: 2,
    createdAt: date, dateCreated: date, updatedAt: date, adminId: company.ownerId, adminName: company.ownerName || 'Demo owner',
    serviceStopIds: hasVisit ? [stopId] : [], tasks: [], purchasedItemsIds: linkedPurchase ? [purchaseIds[0]] : [],
    rate: service.unitAmountCents, ...(finished ? { completedAt: day(offset, 10) } : {}),
    ...(invoiceId ? { salesInvoiceId: invoiceId, invoiceDate: day(offset, 13) } : {}),
  });
  if (hasVisit) nested('serviceStops', stopId, {
    ...site, companyName: link.companyName, address, type: 'Job Visit', typeId: 'system_job_service_stop', category: 'Job',
    serviceStopTypeUseCaseRawValue: 'jobVisit', workOrderId: jobId, jobId, jobName: internalId, internalId: `${internalId}-VISIT`,
    dateCreated: date, serviceDate: operationStatus === 'Scheduled' ? day(2 + workday % 5, 12) : day(offset, 12),
    operationStatus: finished ? 'Finished' : operationStatus === 'In Progress' ? 'In Progress' : 'Not Finished',
    billingStatus: 'Not Invoiced', tech: techName, techId, equipmentId, equipmentIds: [equipmentId],
    estimatedDuration: 60, includeReadings: false, includeDosages: false,
    ...(finished ? { completedAt: day(offset, 10), startTime: day(offset, 9), endTime: day(offset, 10), duration: 60 } : {}),
  });
  if (invoiceId) addJobInvoice({ add, link, jobId, invoiceId, stamp, day, offset, service, paid: billingStatus === 'Paid' });
}

module.exports = { addMockWorkdayHistory };
