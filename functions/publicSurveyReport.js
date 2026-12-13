const select = (value, fields) => Object.fromEntries(fields
  .filter(field => value?.[field] !== undefined)
  .map(field => [field, value[field]]));
const array = value => Array.isArray(value) ? value : [];
const mapValues = (value, map) => Object.fromEntries(Object.entries(value || {}).map(([key, item]) => [key, map(item)]));
const address = value => select(value, ['streetAddress', 'address02', 'city', 'state', 'zip', 'zipCode']);
const photoKeys = [
  'photoUrls', 'photos', 'sitePhotos', 'inspectionPhotos', 'servicePhotos', 'completionPhotos',
  'beforePhotos', 'afterPhotos', 'serviceLocationPhotos', 'bodyOfWaterPhotos', 'equipmentPhotos',
];
const photoFields = [
  'url', 'imageURL', 'imageUrl', 'image', 'src', 'downloadURL', 'photoUrl', 'photoURL', 'thumbnailUrl',
  'publicUrl', 'path', 'caption', 'description', 'name',
];
const photos = value => Object.fromEntries(photoKeys.filter(key => Array.isArray(value?.[key]))
  .map(key => [key, value[key].map(photo => typeof photo === 'string' ? photo : select(photo, photoFields))]));
const waterProfile = value => ({
  ...select(value, ['kind']),
  features: mapValues(value?.features, item => select(item, ['count', 'details', 'condition', 'recommendReplacement'])),
});
const equipmentAudit = value => select(value, ['condition', 'recommendReplacement']);
const fieldSurvey = value => ({
  ...select(value, ['photoChecklist', 'specialEquipmentNotes']),
  waters: mapValues(value?.waters, item => ({
    ...select(item, ['name', 'tested', 'sampleAt', 'condition', 'recommendDraining', 'drainReason', 'observations', 'notes']),
    ...(item?.profile && { profile: waterProfile(item.profile) }),
    readings: mapValues(item?.readings, reading => select(reading, ['reading', 'applicability'])),
  })),
  equipment: mapValues(value?.equipment, item => ({
    ...select(item, ['name', 'waterName', 'make', 'model']),
    ...(item?.audit && { audit: equipmentAudit(item.audit) }),
  })),
  findings: array(value?.findings).map(finding => select(finding, ['title', 'details', 'priority', 'area', 'estimatedAmountCents'])),
});
const measurement = value => select(value, ['name', 'templateName', 'readingName', 'dosageName', 'amount', 'value', 'UOM', 'uom', 'unit']);

const publicSurveyReport = ({ serviceStop, serviceLocation, bodiesOfWater, equipment, stopDataRecords, tasks }) => ({
  serviceStop: {
    ...select(serviceStop, [
      'customerName', 'serviceLocationName', 'tech', 'techName', 'technicianName', 'serviceDate',
      'startTime', 'dateCreated', 'operationStatus', 'status', 'serviceLocationNotes', 'description',
    ]),
    ...(serviceStop.address && { address: address(serviceStop.address) }),
    ...(serviceStop.fieldSurvey && { fieldSurvey: fieldSurvey(serviceStop.fieldSurvey) }),
    ...(serviceStop.customerNotes && { serviceNotes: serviceStop.customerNotes }),
    ...photos(serviceStop),
  },
  serviceLocation: serviceLocation && {
    ...select(serviceLocation, ['nickName', 'name', 'notes', 'locationNotes']),
    ...address(serviceLocation),
    ...(serviceLocation.address && { address: address(serviceLocation.address) }),
    ...photos(serviceLocation),
  },
  bodiesOfWater: bodiesOfWater.map(body => ({
    ...select(body, [
      'id', 'name', 'type', 'bodyOfWaterType', 'waterType', 'material', 'surfaceMaterial', 'gallons',
      'capacityGallons', 'volume', 'sanitizer', 'sanitizerType', 'shape', 'length', 'width', 'depth',
      'shallowEndDepth', 'shallowDepth', 'deepEndDepth', 'deepDepth', 'notes', 'description', 'status', 'operationStatus',
    ]),
    ...(body.fieldSurveyProfile && { fieldSurveyProfile: waterProfile(body.fieldSurveyProfile) }),
    ...photos(body),
  })),
  equipment: equipment.map(item => ({
    ...select(item, [
      'id', 'name', 'type', 'equipmentType', 'make', 'manufacturer', 'model', 'status', 'operationStatus',
      'equipmentStatus', 'needsService', 'needsRepair', 'cleanFilterPressure', 'cleanPressure',
      'currentFilterPressure', 'currentPressure', 'notes', 'serviceNotes', 'recommendationNotes', 'catalogMatchName',
      'catalogModelName', 'lastServiceDate', 'lastServicedAt', 'nextServiceDate', 'nextScheduledServiceDate',
    ]),
    ...(item.fieldSurveyAudit && { fieldSurveyAudit: equipmentAudit(item.fieldSurveyAudit) }),
    ...photos(item),
  })),
  stopDataRecords: stopDataRecords.map(record => ({
    ...select(record, ['bodyOfWaterId', 'observation', 'observations']),
    readings: array(record.readings).map(measurement),
    dosages: array(record.dosages).map(measurement),
    ...photos(record),
  })),
  tasks: tasks.map(task => ({ ...select(task, ['name']), ...photos(task) })),
});

module.exports = { publicSurveyReport };
