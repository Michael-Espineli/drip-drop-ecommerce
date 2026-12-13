import { surveyReportData } from './surveyReportData';
import { printableReportHtml } from '../../utils/reports/reportExport';

test('merges the per-visit snapshot into the exported report with readings, findings and photos', () => {
  const report = surveyReportData({
    companyName: 'Drip Drop Pools',
    serviceStop: {
      tech: 'Test Technician',
      fieldSurvey: {
        waters: {
          main: {
            name: 'Main Pool', sampleAt: '2026-12-11T20:54:00.000Z',
            condition: '2 – Poor', recommendDraining: 'Yes', drainReason: 'Staining',
            readings: { freeChlorine: { reading: '0' }, pH: { reading: '7.5' }, salt: { applicability: 'N/A', reading: '3000' } },
          },
        },
        equipment: { pump: { name: 'Pool Pump', audit: { condition: '2 – Poor', recommendReplacement: 'Yes' } } },
        findings: [{ title: 'Replace Seal', details: '<seal item>', priority: 'Recommended', estimatedAmountCents: 15050 }],
        photoChecklist: { Pump: 'Taken' },
        followUp: { owner: 'Office employee' },
      },
    },
    serviceLocation: { photoUrls: ['https://example.invalid/pool.jpg'] },
    bodiesOfWater: [{ id: 'main', gallons: '12000' }],
    stopDataRecords: [{ bodyOfWaterId: 'main', dosages: [{ name: 'Test dosage', amount: 0, unit: 'oz' }] }],
  });
  const pool = report.summarySections.find(({ title }) => title === 'Main Pool');
  expect(pool.rows).toEqual(expect.arrayContaining([
    { field: 'Free Chlorine (ppm)', value: '0' },
    { field: 'Gallons', value: '12000' },
    { field: 'Reason for Draining', value: 'Staining' },
    expect.objectContaining({ field: 'Sample Date and Time', value: expect.any(String) }),
  ]));
  expect(pool.rows.some(({ field }) => field === 'Salt (ppm)')).toBe(false);
  const html = printableReportHtml(report);
  expect(html).toContain('Drip Drop Pools / Reports');
  expect(html).toContain('Recommend Replacement');
  expect(html).toContain('https://example.invalid/pool.jpg');
  expect(html).toContain('0 oz');
  expect(html).toContain('$150.50');
  expect(html).toContain('&lt;seal item&gt;');
  expect(html).not.toContain('Office employee');
});
