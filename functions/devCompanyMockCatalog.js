const products = [
  ['test_strips', 'Pool test strips', 'Chemicals', 'Box', 1200, 1800],
  ['filter_cartridge', '100 sq ft filter cartridge', 'Parts', 'Unit', 4100, 6900],
  ['pump_seal', 'Pump seal kit', 'Parts', 'Kit', 2400, 4250],
  ['liquid_chlorine', 'Liquid chlorine', 'Chemicals', 'gal', 390, 600],
  ['salt', 'Pool salt', 'Chemicals', 'Bag', 960, 1450],
  ['basket', 'Skimmer basket', 'Parts', 'Unit', 1050, 1900],
];

const services = [
  ['weekly_pool_care', 'Weekly pool care', 'Brush, skim, empty baskets, and test the water.', 14500, 'recurring'],
  ['filter_cleaning', 'Cartridge filter cleaning', 'Clean the cartridges and record the clean pressure.', 9500, 'oneTime'],
  ['salt_cell_cleaning', 'Salt cell cleaning', 'Inspect the cell and remove scale buildup.', 7800, 'oneTime'],
  ['pump_diagnostic', 'Pump diagnostic', 'Check priming, flow, seals, and startup noise.', 12500, 'oneTime'],
  ['water_recovery', 'Water recovery visit', 'Treat cloudy water and check the filtration system.', 18500, 'oneTime'],
];

function addMockCatalog({ nested, prefix, date }) {
  const vendors = ['Example Pool Supply', 'Demo Waterworks Supply'].map((name, index) => {
    const id = `${prefix}_vendor_${index}`;
    nested('settings/vendors/vendor', id, { name, vendorName: name, active: true, dateCreated: date });
    return { id, name };
  });
  const catalog = products.map(([key, name, category, UOM, cost, sellPrice], index) => {
    const id = `${prefix}_product_${key}`;
    const sku = `DEMO-${101 + index}`;
    nested('settings/genericItems/genericItems', id, {
      name, commonName: name, specificName: name, category, subCategory: '', description: name, sku, UOM,
      rate: cost, defaultCostCents: cost, sellPrice, billingRate: sellPrice, storeItems: [], storeItemsIds: [], vendorItemIds: [],
      active: true, billable: true, taxable: false, availableForJobs: true, availableForPartPurchase: true,
      createdAt: date, updatedAt: date, dateUpdated: date,
    });
    return { id, name, sku, category, cost };
  });
  const serviceCatalog = services.map(([key, name, description, unitAmountCents, billingBehavior]) => {
    const id = `${prefix}_service_${key}`;
    nested('salesCatalogItems', id, {
      name, description, unitAmountCents, active: true, currency: 'usd', defaultQuantity: 1, taxable: false,
      type: billingBehavior === 'recurring' ? 'recurringService' : 'service', billingBehavior, sourceType: 'manual',
      createdAt: date, updatedAt: date,
    });
    return { id, name, description, unitAmountCents };
  });
  return { products: catalog, services: serviceCatalog, vendors };
}

const noteExamples = [
  ['field', 'Use the side gate and close the latch before leaving.'],
  ['office', 'Customer prefers Tuesday afternoon for repair appointments.'],
  ['field', 'Keep the skimmer lid clear after brushing the pool.'],
  ['office', 'Discuss a cartridge replacement at the next service check.'],
  ['field', 'Check for leaves in the pump basket after windy days.'],
];
const maintenanceOffsets = [-17, -10, -5, -2, 0, 3, 6, 10, 16, 24, 38, 50];

function addMockCustomerSetup({ nested, prefix, site, index, day, technician }) {
  const dueIn = maintenanceOffsets[index % maintenanceOffsets.length];
  const equipment = (key, fields) => nested('equipment', `${prefix}_${key}_${index}`, {
    ...site, make: 'Example Pool Equipment', isActive: true, dateInstalled: day(-180), photoUrls: [], ...fields,
  });
  const serviceDates = (untilDue, weeks) => ({
    needsService: true, lastServiceDate: day(untilDue - weeks * 7), nextServiceDate: day(untilDue),
    serviceFrequency: weeks, serviceFrequencyEvery: 'Week',
  });
  equipment('filter', {
    name: 'Demo cartridge filter', type: 'Filter', model: 'Cartridge 100', cleanFilterPressure: 12,
    currentPressure: dueIn <= 0 ? 19 + index % 3 : 12 + index % 4,
    status: dueIn < 0 && index % 2 === 0 ? 'Needs Maintenance' : 'Operational', ...serviceDates(dueIn, 8),
  });
  if (index % 4 === 0) equipment('salt_cell', {
    name: 'Demo salt chlorine generator', type: 'Salt Cell', model: 'Salt 25', status: 'Operational', ...serviceDates(dueIn + 6, 10),
  });
  if (index % 5 === 0) equipment('pump', {
    name: 'Demo variable-speed pump', type: 'Pump', model: 'Variable 2 HP', needsService: false,
    status: ['Operational', 'Needs Repair', 'Nonoperational'][Math.floor(index / 5) % 3],
  });
  if (index % 10 === 3) equipment('old_pump', {
    name: 'Previous single-speed pump', type: 'Pump', model: 'Single 1 HP',
    status: 'Replaced', isActive: false, needsService: false, dateUninstalled: day(-12),
  });
  if (index < 8 || index % 6 === 0) {
    const [audience, note] = noteExamples[index % noteExamples.length];
    const date = day(-1 - index % 21, 10);
    nested(`customers/${site.customerId}/notes`, `${prefix}_note_${index}`, {
      ...site, audience, visibility: audience, note, comment: note, text: note, resolved: index % 7 === 0,
      userId: technician.id, userName: technician.name, authorId: technician.id, authorName: technician.name,
      date, createdAt: date, updatedAt: date, dateMillis: date.getTime(), createdAtMillis: date.getTime(), updatedAtMillis: date.getTime(),
    });
  }
}

module.exports = { addMockCatalog, addMockCustomerSetup };
