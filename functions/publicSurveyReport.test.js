const { test } = require('node:test');
const assert = require('node:assert/strict');
const { publicSurveyReport } = require('./publicSurveyReport');

test('public agreement survey keeps customer observations and excludes access codes and office notes', () => {
  const report = publicSurveyReport({
    serviceStop: {
      tech: 'Technician',
      payrollRate: 5000,
      customerNotes: 'Customer instructions',
      fieldSurvey: {
        propertyDraftRevision: '01234567-89ab-cdef-0123-456789abcdef',
        routeStop: '#5',
        followUp: { customerConversation: 'Office notes' },
        findings: [{ title: 'Replace pump', estimatedAmountCents: 45000 }],
        waters: { pool: { readings: { pH: { reading: '7.5' } } } },
      },
    },
    serviceLocation: { gateCode: '1234', fieldSurveyAccess: { lockboxCode: '4567' }, city: 'Irvine' },
    equipment: [{ name: 'Pump', internalCostCents: 10000 }],
    bodiesOfWater: [], stopDataRecords: [], tasks: [],
  });
  assert.deepEqual(report.serviceLocation, { city: 'Irvine' });
  assert.deepEqual(report.equipment, [{ name: 'Pump' }]);
  assert.equal(report.serviceStop.serviceNotes, 'Customer instructions');
  assert.equal(report.serviceStop.payrollRate, undefined);
  assert.equal(report.serviceStop.fieldSurvey.routeStop, undefined);
  assert.equal(report.serviceStop.fieldSurvey.followUp, undefined);
  assert.equal(report.serviceStop.fieldSurvey.propertyDraftRevision, undefined);
  assert.equal(report.serviceStop.fieldSurvey.waters.pool.readings.pH.reading, '7.5');
  assert.equal(report.serviceStop.fieldSurvey.findings[0].title, 'Replace pump');
});
