const { documentId, fail } = require('./companyActor');
const { mockCompanyKey, requireDevProject } = require('./devCompanyMockData');
const { browse, compareOne, dateRange } = require('./quickBooksSandboxPreview');
const { dateKey } = require('./billingCalendar');

function createDevMockAccountingPreview(db, projectId) {
  return async ({ auth, data = {} }) => {
    requireDevProject(projectId);
    if (!auth?.uid) fail('unauthenticated', 'Sign in to preview mock accounting.');
    const companyId = documentId(data.companyId, 'Company');
    const ref = db.collection('companies').doc(companyId);
    const company = (await ref.get()).data();
    if (!company || company.ownerId !== auth.uid) fail('permission-denied', 'Only the owner can preview mock accounting.');
    const prefix = `dev_mock_${mockCompanyKey(companyId)}`;
    const mockCustomer = id => ref.collection('customers').doc(`${prefix}_customer_${id}`).get();
    const paidInvoice = db.collection('salesInvoices').doc(`${prefix}_invoice_paid`);
    const invoiceDocs = await Promise.all([paidInvoice.get(), db.collection('salesInvoices').doc(`${prefix}_invoice_open`).get()]);
    const fixtures = invoiceDocs.filter(doc => doc.data()?.devMockData === true && doc.data()?.companyId === companyId);
    const timeZone = company.billingTimeZone || company.timeZone || 'America/Los_Angeles';
    const day = value => dateKey(value, timeZone).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const externalInvoice = doc => {
      const invoice = doc.data();
      return {
        Id: `qb-demo-${doc.id}`, DocNumber: invoice.invoiceNumber, CustomerRef: { name: invoice.customerName },
        TxnDate: day(invoice.createdAt), DueDate: day(invoice.dueDate),
        CurrencyRef: { value: 'USD' }, TotalAmt: invoice.totalAmountCents / 100,
        Balance: invoice.amountDueCents / 100, TxnTaxDetail: { TotalTax: (invoice.taxAmountCents || 0) / 100 },
        LinkedTxn: invoice.amountPaidCents ? [{ TxnType: 'Payment', TxnId: 'qb-demo-payment' }] : [],
        Line: invoice.lineItems.map(line => ({
          Amount: line.totalAmountCents / 100, Description: line.name,
          SalesItemLineDetail: { ItemRef: { name: line.name }, Qty: line.quantity },
        })),
      };
    };
    const match = fixtures.find(doc => doc.id === paidInvoice.id);
    const inRange = date => date >= data.from && date <= data.through;
    if (data.kind === 'backfill') {
      dateRange(data.from, data.through);
      const rows = await Promise.all(fixtures
        .filter(doc => inRange(day(doc.data().createdAt)))
        .map(doc => compareOne(async () => doc === match ? [externalInvoice(match)] : [], {
          id: doc.id, data: () => ({ taxAmountCents: 0, ...doc.data() }),
        }, timeZone, 'USD')));
      return { rows, nextAfterInvoiceId: null, timeZone };
    }
    const query = async entity => {
      if (data.start > 1 || !fixtures.length) return [];
      if (entity === 'Invoice') return match && inRange(day(match.data().createdAt)) ? [externalInvoice(match)] : [];
      if (entity === 'Item') return data.kind === 'services'
        ? [{ Id: 'qb-demo-service', Name: 'Weekly pool care', Type: 'Service', UnitPrice: 145, Active: true }]
        : [{ Id: 'qb-demo-chlorine', Name: 'Demo liquid chlorine', Type: 'NonInventory', Sku: 'DEMO-CL', UnitPrice: 6, Active: true }];
      const customers = await Promise.all([mockCustomer(0), mockCustomer(2), mockCustomer(4)]);
      return customers.filter(doc => doc.data()?.devMockData === true).map(doc => {
        const row = doc.data(), address = row.billingAddress || {};
        return {
          Id: `qb-demo-${doc.id}`, DisplayName: `${row.firstName} ${row.lastName}`,
          PrimaryEmailAddr: { Address: row.email }, PrimaryPhone: { FreeFormNumber: row.phoneNumber },
          BillAddr: { Line1: address.streetAddress, City: address.city, CountrySubDivisionCode: address.state, PostalCode: address.zip },
          Active: row.active === true,
        };
      });
    };
    return { ...await browse(query, data, 'USD'), currency: 'USD' };
  };
}

module.exports = { createDevMockAccountingPreview };
