import { waterReadingRows } from './waterSurveyReadings';

const present = value => value !== null && value !== undefined && String(value).trim() !== '';
const first = (...values) => values.find(present);
const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value ?? '').trim();
const join = (...values) => values.filter(present).join(' · ');

const dateLabel = (value, includeTime) => {
  if (!value) return '';
  const date = value.toDate?.() || new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, {
    dateStyle: 'medium', ...(includeTime && { timeStyle: 'short' }),
  });
};
const money = cents => Number.isFinite(cents)
  ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
  : '';
const details = (title, entries) => ({
  title,
  columns: [{ key: 'field', label: 'Field' }, { key: 'value', label: 'Details' }],
  rows: entries.filter(([, value]) => present(value)).map(([field, value]) => ({ field, value: text(value) })),
});
const waterTitle = body => first(body.name, body.type, body.bodyOfWaterType, 'Body of Water');
const equipmentTitle = item => first(item.name, [item.make, item.model].filter(Boolean).join(' '), item.type, 'Equipment');
const mergeRecords = (saved, snapshot) => {
  const groups = new Map(saved.map(record => [record.id, { record }]));
  Object.entries(snapshot || {}).forEach(([id, audit]) => groups.set(id, { ...groups.get(id), audit }));
  return [...groups.values()];
};
const photosFor = (record = {}, extraKey) => [
  'photoUrls', 'photos', 'sitePhotos', 'inspectionPhotos', 'servicePhotos', 'completionPhotos', 'beforePhotos', 'afterPhotos', extraKey,
].flatMap(key => list(record[key]));
const photoUrl = photo => typeof photo === 'string' ? photo : first(
  photo?.url, photo?.imageURL, photo?.imageUrl, photo?.image, photo?.src, photo?.downloadURL,
  photo?.photoUrl, photo?.photoURL, photo?.thumbnailUrl, photo?.publicUrl, photo?.path,
);

export function surveyReportData({
  serviceStop: stop = {}, serviceLocation: location = {}, bodiesOfWater = [], equipment = [],
  stopDataRecords = [], tasks = [], companyName, customerName, agreementTitle, internal = false,
} = {}) {
  location = location || {};
  const survey = stop.fieldSurvey || {};
  const address = ['streetAddress', 'address02', 'city', 'state', 'zip'].map(key =>
    first(stop.address?.[key], location.address?.[key], location[key],
      key === 'zip' ? first(stop.address?.zipCode, location.address?.zipCode, location.zipCode) : undefined)
  ).filter(present).join(', ');
  const waters = mergeRecords(bodiesOfWater, survey.waters);
  const auditedEquipment = mergeRecords(equipment, survey.equipment);
  const locationNotes = text(first(location.notes, location.locationNotes, stop.serviceLocationNotes, stop.description));
  const [siteNotes = '', legacyFindings = ''] = locationNotes.split(/(?:^|\n)\s*Survey Findings\s*\n/i, 2);
  const findingRows = list(survey.findings).map(finding => ({
    finding: finding.title || 'Recommendation', priority: finding.priority, area: finding.area,
    scope: finding.details, amount: money(finding.estimatedAmountCents),
  }));
  const structuredTitles = new Set(findingRows.map(finding => finding.finding));
  legacyFindings.split('\n').map(line => line.trim().replace(/^\d+\.\s*/, '')).filter(Boolean)
    .filter(line => !structuredTitles.has(line.replace(/^\[.*?\]\s*[^:]+:\s*/, '').split(' - ')[0]))
    .forEach(finding => findingRows.push({ finding }));

  const sections = [
    details('Visit Summary', [
      ['Customer', first(customerName, stop.customerName)], ['Property', first(location.nickName, location.name, stop.serviceLocationName)],
      ['Address', address],
      ['Survey Date', dateLabel(first(stop.serviceDate, stop.startTime, stop.dateCreated))],
      ['Visit Status', first(stop.operationStatus, stop.status)], ['Service Agreement', agreementTitle],
      ['Location Notes', siteNotes.trim()], ['Service Notes', first(stop.serviceNotes, stop.technicianServiceNotes, stop.fieldNotes, stop.notes)],
    ]),
    {
      title: 'Service Recommendations',
      columns: [['finding', 'Recommendation'], ['priority', 'Priority'], ['area', 'Area'], ['scope', 'Scope'], ['amount', 'Estimate']]
        .map(([key, label]) => ({ key, label, align: key === 'amount' ? 'right' : undefined })),
      rows: findingRows,
    },
    ...waters.map(({ record = {}, audit = {} }) => {
      const profile = audit.profile || record.fieldSurveyProfile || {};
      const readings = waterReadingRows(audit);
      return details(first(audit.name, waterTitle(record)), [
        ['Water Type', first(profile.kind, record.type, record.bodyOfWaterType, record.waterType)],
        ['Status', first(record.status, record.operationStatus)],
        ['Gallons', first(record.gallons, record.capacityGallons, record.volume)],
        ['Material', first(record.material, record.surfaceMaterial)], ['Sanitizer', first(record.sanitizer, record.sanitizerType)],
        ['Shape', record.shape], ['Length', record.length], ['Width', record.width], ['Depth', record.depth],
        ['Shallow Depth', first(record.shallowEndDepth, record.shallowDepth)],
        ['Deep Depth', first(record.deepEndDepth, record.deepDepth)],
        ...Object.entries(profile.features || {}).map(([label, feature]) => [label, join(
          present(feature.count) ? `Count ${feature.count}` : '', feature.details, feature.condition,
          feature.recommendReplacement && `Replacement ${feature.recommendReplacement}`,
        )]),
        ['Water Condition', audit.condition], ['Observations', list(audit.observations).join(', ')],
        ['Recommend Draining', audit.recommendDraining], ['Reason for Draining', audit.drainReason],
        ['Condition Notes', audit.notes], ['Pool Notes', first(record.notes, record.description)],
        ['Water Tested and Recorded', audit.tested],
        ['Sample Date and Time', readings.length ? dateLabel(audit.sampleAt, true) : ''],
        ...readings,
      ]);
    }),
    ...auditedEquipment.map(({ record = {}, audit = {} }) => details(first(audit.name, equipmentTitle(record)), [
      ['Body of Water', audit.waterName], ['Equipment Type', first(record.type, record.equipmentType)],
      ['Make', first(audit.make, record.make, record.manufacturer)], ['Model', first(audit.model, record.model)],
      ['Catalog Match', first(record.catalogMatchName, record.catalogModelName)],
      ['Status', first(record.status, record.operationStatus, record.equipmentStatus)],
      ['Needs Service', first(record.needsService, record.needsRepair)],
      ['Condition', (audit.audit || record.fieldSurveyAudit)?.condition],
      ['Recommend Replacement', (audit.audit || record.fieldSurveyAudit)?.recommendReplacement],
      ['Clean Pressure', first(record.cleanFilterPressure, record.cleanPressure)],
      ['Current Pressure', first(record.currentFilterPressure, record.currentPressure)],
      ['Last Service', dateLabel(first(record.lastServiceDate, record.lastServicedAt))],
      ['Next Service', dateLabel(first(record.nextServiceDate, record.nextScheduledServiceDate))],
      ['Notes', first(record.notes, record.serviceNotes, record.recommendationNotes)],
    ])),
    details('Survey Photos & Equipment Notes', [
      ['Equipment Notes', survey.specialEquipmentNotes],
      ...Object.entries(survey.photoChecklist || {}),
      ['Photo Notes', internal ? survey.photoNotes : ''],
    ]),
  ];
  stopDataRecords.forEach(record => {
    const water = bodiesOfWater.find(body => body.id === record.bodyOfWaterId);
    const measurements = (items, fallback) => list(items).flatMap(item => {
      const amount = first(item.amount, item.value);
      return present(amount) ? [[first(item.name, item.templateName, item.readingName, item.dosageName, fallback),
        [amount, first(item.UOM, item.uom, item.unit)].filter(present).join(' ')]] : [];
    });
    sections.push(details(water ? `${waterTitle(water)} – Visit Readings & Dosages` : 'Visit Readings & Dosages', [
      ...measurements(record.readings, 'Reading'), ...measurements(record.dosages, 'Dosage'),
      ['Observations', [record.observation || record.observations || []].flat().filter(present).join(', ')],
    ]));
  });

  if (internal) {
    const followUp = survey.followUp || {};
    const recommendation = stop.fieldEstimateWorkflow?.initialSurveyRecommendation || {};
    sections.push(details('Office Follow-up', [
      ['Route Stop', survey.routeStop], ['Site Contact', location.mainContact?.name],
      ['Estimate Status', followUp.status], ['Estimate Owner', followUp.owner],
      ['Date Sent', dateLabel(followUp.sentAt)], ['Follow-up Date', dateLabel(followUp.followUpAt)],
      ['Recommended Service Price', money(first(recommendation.recommendedPriceCents, stop.recommendedServiceAgreementPriceCents, stop.fieldRecommendedServiceAgreementPriceCents))],
      ['Rate', first(recommendation.rateType, stop.recommendedServiceAgreementRateType)],
      ['Field Notes', first(recommendation.notes, stop.recommendedServiceAgreementNotes)],
      ['Other Recommendations', followUp.otherRecommendations], ['Customer Conversation Notes', followUp.customerConversation],
    ]));
    sections.push({
      title: 'Visit Tasks',
      columns: [['name', 'Task'], ['status', 'Status'], ['workerName', 'Assigned To']].map(([key, label]) => ({ key, label })),
      rows: tasks.filter(task => present(task.name)),
    });
  }

  const photos = new Map();
  [
    ['Site', photosFor(location, 'serviceLocationPhotos')], ['Visit', photosFor(stop)],
    ...bodiesOfWater.map(body => [waterTitle(body), photosFor(body, 'bodyOfWaterPhotos')]),
    ...equipment.map(item => [equipmentTitle(item), photosFor(item, 'equipmentPhotos')]),
    ...stopDataRecords.map(record => ['Visit', photosFor(record)]),
    ...tasks.map(task => [task.name || 'Task', photosFor(task)]),
  ].forEach(([label, items]) => items.forEach((photo, index) => {
    const url = photoUrl(photo);
    if (/^https?:\/\//i.test(url) && !photos.has(url)) {
      photos.set(url, { url, caption: first(photo?.caption, photo?.description, photo?.name, `${label} Photo ${index + 1}`) });
    }
  }));

  return {
    title: 'Service Agreement Survey Report',
    companyName: companyName || stop.companyName,
    preparedBy: first(stop.tech, stop.techName, stop.technicianName),
    summarySections: sections.filter(section => section.rows.length),
    photos: [...photos.values()],
  };
}
