import { openCustomerPrint } from './customerPrint';
import { printableSurveyReportHtml } from '../components/fieldSurvey/printableSurveyReport';

const report = {
  title: 'Service Agreement Survey Report',
  companyName: 'Company & Pool',
  preparedBy: 'Alex',
  summarySections: [{
    title: 'Main Pool',
    columns: [{ key: 'field', label: 'Field' }, { key: 'value', label: 'Details' }],
    rows: [{field: 'Gallons', value: '15000'}, {field: 'Shape', value: 'Rectangle'}],
  }],
  generatedAt: new Date('2026-12-21T18:00:00Z'),
};

test('survey photos paginate in order with four per sheet and a partial last sheet', () => {
  const photos = Array.from({ length: 101 }, (_, index) => ({
    url: `https://example.test/photo-${index + 1}?key=1&view=2`,
    caption: `Photo ${index + 1} <site>`,
  }));
  const html = printableSurveyReportHtml({ ...report, photos });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const sheets = [...doc.querySelectorAll('.report-photo-sheet')];
  const cards = [...doc.querySelectorAll('.report-photo-card')];

  expect(sheets).toHaveLength(26);
  expect(sheets.slice(0, -1).every(sheet => sheet.querySelectorAll('figure').length === 4)).toBe(true);
  expect(sheets[25].querySelectorAll('figure')).toHaveLength(1);
  expect(sheets[25].textContent).toContain('Photo 101 of 101');
  expect(cards.map(card => card.querySelector('img').getAttribute('src'))).toEqual(photos.map(photo => photo.url));
  expect(cards[100].querySelector('figcaption').textContent).toContain(photos[100].caption);
  expect(doc.querySelector('site')).toBeNull();
  expect(doc.querySelector('header').textContent).toContain(report.companyName);
  expect(doc.querySelector('.survey-metrics svg')).not.toBeNull();
});

test('Blue Tile keeps visit, pool, and equipment sections intact when a gallery is added', () => {
  const fieldSection = (title, rows) => ({
    title, columns: report.summarySections[0].columns,
    rows: rows.map(([field, value]) => ({ field, value })),
  });
  const survey = {
    ...report,
    summarySections: [
      fieldSection('Visit Summary', [
        ['Customer', 'Jamie'], ['Property', 'Rivera Residence'], ['Address', '123 Poolside Lane'],
        ['Survey Date', 'Dec 21, 2026'], ['Visit Status', 'Finished'], ['Service Notes', 'Bring a brush'],
      ]),
      { title: 'Service Recommendations', columns: [{ key: 'finding' }, { key: 'scope' }, { key: 'area', label: 'Area' }],
        rows: [{ finding: 'Filter maintenance', scope: 'The filter is operational.', area: 'Equipment' }] },
      fieldSection('Main Pool', [['Gallons', '15000'], ['Material', 'Plaster'], ['Shape', 'Rectangle'], ['Skimmers', '1']]),
      fieldSection('Pump', [['Equipment Type', 'Pump'], ['Status', 'Operational']]),
      fieldSection('Filter', [['Equipment Type', 'Filter'], ['Status', 'Operational'], ['Needs Service', 'Yes']]),
      fieldSection('Office Follow-up', [['Site Contact', 'Jamie']]),
    ],
  };
  const render = photos => new DOMParser().parseFromString(printableSurveyReportHtml({ ...survey, photos }), 'text/html');
  const doc = render([{ url: 'https://example.test/photo-1' }]);
  const withoutPhotos = render([]);
  const sections = '.survey-hero, .survey-section';
  expect([...doc.querySelectorAll(sections)].map(el => el.innerHTML))
    .toEqual([...withoutPhotos.querySelectorAll(sections)].map(el => el.innerHTML));
  expect(doc.querySelector('.survey-hero h1').innerHTML).toBe('Service Agreement<br>Survey Report');
  expect(doc.querySelector('.survey-visit-top .survey-status').textContent).toBe('Finished');
  expect(doc.querySelector('.survey-visit-extras').textContent).toContain('Bring a brush');
  expect(doc.querySelector('.survey-recommendation-icon svg')).not.toBeNull();
  expect(doc.querySelector('.survey-metrics').children).toHaveLength(3);
  expect(doc.querySelectorAll('.survey-pair .survey-equipment h2 .survey-status')).toHaveLength(2);
  expect(doc.querySelector('.survey-follow-up').textContent).toContain('Jamie');
  expect(doc.querySelector('.survey-photo-link').getAttribute('href')).toBe('#site-photos');
  expect(doc.querySelector('#site-photos figure img')).not.toBeNull();
});

test('a survey with no photos creates no photo sheets', () => {
  const doc = new DOMParser().parseFromString(printableSurveyReportHtml({ ...report, photos: [] }), 'text/html');
  expect(doc.querySelector('.report-photo-summary,.report-photo-sheet')).toBeNull();
});

test('printing waits for decoded photos and marks a failed image in its own card', async () => {
  const doc = document.implementation.createHTMLDocument();
  const img = doc.createElement('img');
  const pending = doc.createElement('img');
  const card = doc.createElement('div');
  card.className = 'report-photo-media';
  card.append(img);
  doc.body.append(card, pending);
  const wrote = jest.spyOn(doc, 'write').mockImplementation(() => {});
  jest.spyOn(doc, 'open').mockImplementation(() => doc);
  jest.spyOn(doc, 'close').mockImplementation(() => {});
  let finishPhoto;
  img.decode = jest.fn().mockRejectedValue(new Error('Unavailable'));
  pending.decode = jest.fn().mockImplementation(() => new Promise(resolve => { finishPhoto = resolve; }));
  const print = jest.fn();
  const open = jest.spyOn(window, 'open').mockReturnValue({ document: doc, focus: jest.fn(), print });

  try {
    expect(openCustomerPrint('<html></html>')).toBe(true);
    expect(wrote).toHaveBeenCalledWith('<html></html>');
    expect(print).not.toHaveBeenCalled();
    finishPhoto();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(print).toHaveBeenCalledTimes(1);
    expect(card.hasAttribute('data-unavailable')).toBe(true);
  } finally {
    open.mockRestore();
  }
});
