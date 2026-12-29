const { fail } = require('./companyActor');
const { hash, realmId } = require('./quickBooksSandboxClient');

const demoItemTypes = { service: 'Service', chemical: 'NonInventory' };
const safeName = value => typeof value === 'string' && value.trim() && value.length <= 65 && !/[\u0000-\u001f\u007f\\:]/.test(value);

function canPrepareDemoMatches(invoice, customer) {
  return invoice?.devMockData === true && customer?.devMockData === true && invoice.invoiceNumber?.startsWith('DEMO-') &&
    /@[^@]+\.example\.test$/i.test(customer.email || '') && safeName(invoice.customerName) &&
    invoice.taxAmountCents === 0 && Array.isArray(invoice.lineItems) && invoice.lineItems.length > 0 && invoice.lineItems.length <= 5 &&
    invoice.lineItems.every(line => safeName(line?.name) && Object.hasOwn(demoItemTypes, line.type) && (line.taxable == null || line.taxable === false));
}

async function prepareDemoMatches({ invoice, customer, companyId, query, create, checkAccess, matchedCustomerId }) {
  if (!canPrepareDemoMatches(invoice, customer)) fail('failed-precondition', 'This preparation step is only available for synthetic demo invoices.');
  const scope = hash(companyId).slice(0, 10);
  const demoName = label => `${label} (DripDrop demo ${scope})`;
  async function ensure(entity, field, name, body, check) {
    const escaped = name.replace(/'/g, "\\'");
    const candidates = await query(entity, `SELECT * FROM ${entity} WHERE ${field} = '${escaped}' AND Active IN (true, false) MAXRESULTS 2`);
    if (candidates.length > 1) fail('already-exists', 'More than one QuickBooks demo record has the expected name.');
    await checkAccess();
    const saved = candidates[0] || await create(entity, body, `dd-demo-${hash(JSON.stringify([entity, name])).slice(0, 40)}`);
    if (!realmId(saved?.Id) || saved[field] !== name || saved.Active === false || !check(saved)) {
      fail('failed-precondition', 'A QuickBooks demo match has different settings. Review that record before continuing.');
    }
    return saved;
  }

  const accounts = await query('Account', "SELECT * FROM Account WHERE AccountType = 'Income' AND Active = true MAXRESULTS 100");
  const sales = accounts.filter(account => account.AccountSubType === 'SalesOfProductIncome' && realmId(account.Id));
  const account = sales.find(candidate => candidate.Name === 'Sales of Product Income') || (sales.length === 1 ? sales[0] : null);
  if (!account) fail('failed-precondition', 'Choose a Sales of Product Income account in the QuickBooks sandbox before preparing demo items.');

  const displayName = demoName(invoice.customerName);
  const quickBooksCustomerId = matchedCustomerId || (await ensure('Customer', 'DisplayName', displayName, { DisplayName: displayName }, () => true)).Id;
  const items = [];
  for (const line of invoice.lineItems) {
    const name = demoName(line.name);
    const type = demoItemTypes[line.type];
    const item = await ensure('Item', 'Name', name, { Name: name, Type: type, Taxable: false, IncomeAccountRef: { value: account.Id } },
      row => row.Type === type && row.Taxable !== true && row.IncomeAccountRef?.value === account.Id);
    items.push({ id: item.Id, type });
  }
  return { quickBooksCustomerId, items };
}

module.exports = { canPrepareDemoMatches, prepareDemoMatches };
