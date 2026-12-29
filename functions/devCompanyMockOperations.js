const DEMO_ASSETS = 'https://the-pool-app-dev.web.app/dev-fixtures';

function addMockOperations({ add, nested, company, companyName, households, prefix, techId, techName, day, tripRouteId, tripDay }) {
  const date = day(-1, 10), end = day(-1, 11);
  const { site } = households[4];
  const { site: maintenanceSite } = households[0];
  const jobId = `${prefix}_job_open`, vehicleId = `${prefix}_van`;
  const equipmentId = `${prefix}_filter_0`, repairId = `${prefix}_repair`;
  const itemId = `${prefix}_shopping`, approvalId = `${prefix}_approval`;
  const receiptId = `${prefix}_receipt`, purchaseId = `${prefix}_purchase_receipt`;
  const shiftId = `${prefix}_shift`;
  const photoUrl = `${DEMO_ASSETS}/filter-inspection.png`;
  const reportUrl = `${DEMO_ASSETS}/inspection.html`;

  nested('repairRequests', repairId, {
    ...site, locationId: site.serviceLocationId, equipmentId: `${prefix}_filter_4`,
    requesterId: techId, requesterName: techName, date, status: 'Converted To Job', issuePriorityLevel: 2,
    description: 'The pump makes a rattling sound during startup.', jobIds: [jobId],
    photoUrls: [{ imageURL: photoUrl, url: photoUrl }],
  });
  nested('repairRequests', `${prefix}_repair_unresolved`, {
    ...maintenanceSite, locationId: maintenanceSite.serviceLocationId, equipmentId,
    requesterId: techId, requesterName: techName, date, status: 'Unresolved', issuePriorityLevel: 2,
    description: 'The filter pressure rises again shortly after a cleaning.', jobIds: [],
    photoUrls: [{ imageURL: photoUrl, url: photoUrl }],
  });
  nested(`equipment/${equipmentId}/serviceHistory`, `${prefix}_filter_service`, {
    ...maintenanceSite, equipmentId, type: 'Maintenance', date, techId, techName,
    description: 'Cleaned the cartridge filter and confirmed 12 PSI after restarting the pump.',
    photoUrls: [{ imageURL: photoUrl, url: photoUrl }],
  });
  nested(`customers/${site.customerId}/attachments`, `${prefix}_inspection_report`, {
    name: 'Demo equipment inspection report', description: 'Sample filter inspection and service notes.',
    url: reportUrl, createdAt: date,
  });
  nested('shoppingList', itemId, {
    ...site, jobId, workOrderId: jobId, partApprovalRequestId: approvalId,
    name: 'Demo pump seal kit', description: 'Seal kit for the demo pump repair.',
    category: 'Job', subCategory: 'Product', quantity: '1', quantityString: '1', price: 2400, date, createdAt: date,
    productId: `${prefix}_product_pump_seal`, genericItemId: `${prefix}_product_pump_seal`,
    purchaserId: techId, purchaserName: techName, invoiced: false,
    status: 'Need to Purchase', assignedTechId: techId, assignedTechName: techName, billable: false,
  });
  add('customerPartApprovals', approvalId, {
    ...site, email: households[4].link.email, customerEmail: households[4].link.email, jobId,
    shoppingListItemId: itemId, itemName: 'Demo pump seal kit', quantity: '1',
    status: 'pending', approvalStatus: 'pending', plannedUnitPriceCents: 2400, plannedTotalPriceCents: 2400,
    paymentPreference: 'delivery', createdAt: date, updatedAt: date,
  });
  nested('receipts', receiptId, {
    invoiceNum: 'DEMO-RECEIPT-1', storeName: 'Example Pool Supply', rawVendorName: 'Example Pool Supply',
    storeId: `${prefix}_vendor_0`, techId, techName, tech: techName, date,
    cost: 2400, tax: 0, costAfterTax: 2400, numberOfItems: 1, purchasedItemIds: [purchaseId],
    pdfUrlList: [`${DEMO_ASSETS}/receipt.html`], notes: 'Synthetic purchase receipt for two boxes of test strips.',
  });
  nested(`customers/${maintenanceSite.customerId}/attachments`, `${prefix}_purchase_receipt`, {
    name: 'Demo purchase receipt', url: `${DEMO_ASSETS}/receipt.html`, description: 'Example Pool Supply receipt.', createdAt: date,
  });

  nested('vehicals', vehicleId, {
    nickName: 'Demo service van', make: 'Ford', model: 'Transit', year: '2022', plate: 'DEMO01',
    miles: 18420, status: 'Active', datePurchased: day(-2), assignedTechId: techId,
  });
  if (tripRouteId) {
    const tripStart = day(tripDay, 8), tripEnd = day(tripDay, 9);
    nested('activeRouteLogs', `${prefix}_trip_log_${tripRouteId}`, {
      activeRouteId: tripRouteId, userId: techId, userName: techName, techId, techName, type: 'Driving', startTime: tripStart,
      endTime: tripEnd, startLatitude: 33.7475, startLongitude: -118.1782, endLatitude: 33.749, endLongitude: -118.176,
      durationSeconds: 3600, current: false,
    });
    [[33.7475, -118.1782], [33.7483, -118.1772], [33.749, -118.176]].forEach(([latitude, longitude], index) => {
      nested('activeRouteLocations', `${prefix}_track_${tripRouteId}_${index}`, {
        activeRouteId: tripRouteId, userId: techId, latitude, longitude, time: new Date(tripStart.getTime() + index * 600000),
      });
    });
  }
  nested('shifts', shiftId, {
    techId, techName, date, startTime: date, endTime: end, isCurrent: false,
    hourlyRateSnapshot: 25, employeePayBasis: 'hourly',
  });
  nested('workLogs', `${prefix}_work_log`, {
    shiftId, userId: techId, userName: techName, companyName, type: 'Working', startTime: date, endTime: end,
    current: false, startLatitude: 0, startLongitude: 0, endLatitude: 0, endLongitude: 0,
  });
  const statementId = `${prefix}_statement`, lineId = `${prefix}_pay_line`;
  nested('technicianPayLineItems', lineId, {
    shiftId, technicianId: techId, technicianName: techName, workerType: 'Employee',
    calculationStatus: 'approved', sourceType: 'workLog', payType: 'hourly', description: 'Demo time clock shift',
    totalAmountCents: 2500, unitAmountCents: 2500, quantity: 1, durationMinutes: 60,
    completedDate: date, createdAt: end, payStatementId: statementId,
  });
  nested('technicianPayStatements', statementId, {
    technicianId: techId, technicianName: techName, workerType: 'Employee',
    startDate: day(-1), endDate: end, lineItemIds: [lineId], subtotalCents: 2500, adjustmentCents: 0,
    totalCents: 2500, status: 'draft', statementReference: 'PS-DEMO-1', createdAt: end, createdByUserId: company.ownerId,
  });
  nested('workOffers', `${prefix}_offer`, {
    jobId, customerId: site.customerId, customerName: site.customerName, serviceLocationId: site.serviceLocationId,
    title: 'Demo pump inspection', description: 'Inspect the pump and verify the cause of the startup noise.',
    status: 'Posted', offerType: 'Company', workPurpose: 'diagnostic', paySource: 'Offered Amount',
    offeredAmountCents: 6500, estimatedPayTotalCents: 6500, createdAt: date, updatedAt: end,
    createdByUserId: company.ownerId, proposedStartDate: day(1, 9), claims: [], serviceStopIds: [],
    schemaVersion: 2, revision: 1,
  });

  const chatId = `${prefix}_team_chat`, messageId = `${prefix}_chat_message`;
  const message = 'The demo filter has been cleaned. Please check the pump repair request before the next visit.';
  add('chats', chatId, {
    title: 'Demo route handoff', companyName, senderCompanyId: company.id || '',
    visibility: 'companyInternal', audience: 'internal', targetType: 'companyUser',
    participantIds: [company.ownerId, techId], participantCompanyIds: [company.id].filter(Boolean),
    participants: [
      { userId: techId, userName: techName, companyId: company.id || '', companyName, accountType: 'Company' },
      { userId: company.ownerId, userName: company.ownerName || 'Company owner', companyId: company.id || '', companyName, accountType: 'Company' },
    ],
    createdByUserId: techId, lastMessage: message, lastMessageId: messageId, lastMessageKind: 'text',
    userWhoHaveNotRead: [], companyIdsWhoHaveNotRead: [], mostRecentChat: date, updatedAt: date, createdAt: date,
  });
  add(`chats/${chatId}/messages`, messageId, {
    chatId, message, kind: 'text', senderId: techId, senderName: techName, senderCompanyId: company.id || '',
    receiverId: company.ownerId, receiverCompanyId: '', attachments: [], read: true, dateSent: date,
  });

  nested('stripePayouts', `${prefix}_payout`, {
    amountCents: 12500, currency: 'usd', status: 'paid', stripeCreatedAt: date, arrivalDate: end,
    reconciliationStatus: 'manualPayoutReview', description: 'Simulated payout for a mock bank statement.',
  });
  const paidInvoiceId = `${prefix}_invoice_paid`, paidPaymentId = `${prefix}_payment_paid`;
  add(`salesPayments/${paidPaymentId}/receiptDeliveries`, 'demo', {
    invoiceId: paidInvoiceId, paymentId: paidPaymentId, status: 'sent', recipientEmail: households[0].link.email,
    sentAt: date, createdAt: date, provider: 'simulation',
  });
  const { link, agreementId } = households[2];
  const refundInvoiceId = `${prefix}_refund_invoice`, refundPaymentId = `${prefix}_refund_payment`;
  add('salesInvoices', refundInvoiceId, {
    ...link, agreementId, invoiceNumber: 'DEMO-REFUND', type: 'oneTime', status: 'paid',
    lineItems: [{ id: 'service', name: 'Demo filter inspection', type: 'service', quantity: 1, unitAmountCents: 4500, totalAmountCents: 4500 }],
    currency: 'usd', subtotalAmountCents: 4500, taxAmountCents: 0, totalAmountCents: 4500,
    amountPaidCents: 3500, amountRefundedCents: 1000, refundCreditCents: 1000, amountDueCents: 0,
    deliveryMethod: 'none', receiptsEnabled: false, createdAt: date, dueDate: date, updatedAt: end,
  });
  add('salesPayments', refundPaymentId, {
    ...link, agreementId, invoiceId: refundInvoiceId, method: 'stripeCard', status: 'partiallyRefunded',
    currency: 'usd', amountCents: 4500, refundedAmountCents: 1000, netAmountCents: 3500, grossPosted: true,
    referenceNumber: 'DEMO-REFUND', receiptsEnabled: false, createdAt: date, receivedAt: date, updatedAt: end,
  });
  add('salesPaymentAdjustments', `${prefix}_refund`, {
    ...link, invoiceId: refundInvoiceId, paymentId: refundPaymentId, kind: 'refund', status: 'succeeded', amountCents: 1000,
    currency: 'usd', cashMovements: [{ id: `${prefix}_refund_movement`, amountCents: -1000, currency: 'usd', createdAtMillis: end.getTime() }],
    createdAt: end, updatedAt: end,
  });
}

module.exports = { addMockOperations, DEMO_ASSETS };
