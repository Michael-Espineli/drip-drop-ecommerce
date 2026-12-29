const fields = (type, pairs, options) => pairs.map(([id, label]) => ({ id, label, type, ...(options ? { options } : {}) }));
const confidence = ['Not seen', 'Need help', 'Somewhat confident', 'Confident'];
const observation = ['Not observed', 'Needs coaching', 'Meets expectations', 'Strong'];
const currentSkills = [
  ['water', 'Water testing & chemistry accuracy'], ['chemicals', 'Chemical dosing & handling safety'],
  ['cleaning', 'Cleaning quality & consistency'], ['equipment', 'Equipment checks & preventive care'],
  ['troubleshooting', 'Troubleshooting & escalation'], ['efficiency', 'Route efficiency & time management'],
  ['records', 'Service documentation & follow-through'], ['customer', 'Customer communication & property care'],
  ['safety', 'PPE, site safety & securing gates'],
];
const newBasics = [
  ['water', 'Pool testing & water chemistry'], ['chemicals', 'Chemical handling & dosing'],
  ['cleaning', 'Skimming, brushing & vacuuming'], ['equipment', 'Baskets, pumps & filters'],
];
const newEquipment = [
  ['filter', 'Filter inspection & troubleshooting'], ['vacuum', 'Vacuum inspection & troubleshooting'],
  ['timers', 'Timers inspection & troubleshooting'],
];
const newServiceSkills = [
  ['efficiency', 'Service sequence & route efficiency'], ['records', 'Service records & issue reporting'],
  ['customer', 'Customer communication & property care'], ['flow', 'Water flow'],
];

function evaluationForm(mode, kind) {
  const training = mode === 'training';
  const reflection = kind === 'reflection';
  if (reflection) {
    const equipment = [['singlePump', 'Single-speed pump inspection & troubleshooting'],
      ['variablePump', 'Variable-speed pump inspection & troubleshooting'], ...newEquipment,
      ['controls', 'Control system inspection & troubleshooting']];
    return [
      ...fields('choice', training ? [...newBasics, ...equipment, ...newServiceSkills] : currentSkills, confidence),
      ...fields('notes', [
        ['before', training ? 'What did you already know or feel comfortable with?' : 'What were you already doing well?'],
        ['learned', training ? 'What did you learn or practice?' : 'What did you learn, improve or change?'],
        ['practice', 'What still needs more practice?'],
      ]),
      ...fields('check', [['acknowledgment', 'Acknowledge this reflection']]),
    ];
  }
  return [
    ...fields('choice', training ? [...newBasics, ['pump', 'Pump inspection & troubleshooting'], ...newEquipment, ...newServiceSkills] : currentSkills,
      training ? confidence : observation),
    ...fields('notes', [['strengths', 'Strengths demonstrated'], ['coaching', 'Areas to improve and coaching provided'], ['next', 'Next steps and practice priorities']]),
    ...fields('choice', [['outcome', 'Overall']], training ? ['Continue training', 'Ready with support', 'Ready for independent work'] :
      ['On track', 'Coaching needed', 'Follow-up ride-along needed']),
    ...fields('date', [['followUp', 'Follow-up date']]),
    ...(training ? fields('check', [['reflectionReviewed', 'Trainer reviewed the trainee reflection']]) : []),
    ...fields('check', [['acknowledgment', 'Acknowledge this evaluation']]),
  ];
}

const auditForm = [
  ...fields('notes', [['access', 'Access notes']]),
  ...fields('photo', [['locationPhoto', 'Location photo'], ['gatePhoto', 'Gate photo'], ['poolPhoto', 'Pool photo'], ['equipmentPhoto', 'Equipment photo']]),
  ...['Pump', 'Filter', 'Vacuum', 'Heater'].flatMap(label => {
    const id = label.toLowerCase();
    return [
      ...fields('text', [[`${id}Make`, `${label} make`], [`${id}Model`, `${label} model`]]),
      ...fields('check', [[`${id}Recorded`, `${label} already recorded`]]),
      ...fields('choice', [[`${id}Condition`, `${label} condition`]], ['1', '2', '3', '4', '5', 'N/A']),
      ...fields('choice', [[`${id}Replace`, `Recommend ${id} replacement`]], ['Yes', 'No']),
    ];
  }),
  ...fields('choice', [['waterCondition', 'Water condition']], ['1', '2', '3', '4', '5']),
  ...fields('choice', [['drain', 'Recommend draining']], ['Yes', 'No']),
  ...fields('notes', [['drainReason', 'Reason for drain recommendation'], ['recommendations', 'Other recommendations'], ['conversation', 'Customer conversation notes']]),
];

function validateAnswers(form, input, fail) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid-argument', 'Enter the form answers.');
  const answers = {};
  for (const field of form) {
    const value = input[field.id];
    if (value === '' || value == null) continue;
    if (typeof value !== 'string' || value.length > 1600) fail('invalid-argument', `Check ${field.label}.`);
    if (field.options && !field.options.includes(value)) fail('invalid-argument', `Select an option for ${field.label}.`);
    if (field.type === 'check' && value !== 'Yes') fail('invalid-argument', `Check ${field.label}.`);
    if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('invalid-argument', `Enter a date for ${field.label}.`);
    if (field.type === 'photo' && !/^[0-9a-f]{32}$/.test(value)) fail('invalid-argument', `Upload ${field.label.toLowerCase()}.`);
    answers[field.id] = value.trim();
  }
  if (answers.drain === 'Yes' && !answers.drainReason) fail('invalid-argument', 'Enter a reason for recommending a drain.');
  return answers;
}

function formNotes(form, answers = {}) {
  return form.filter(field => answers[field.id]).map(field => `${field.label}: ${field.type === 'photo' ? 'Photo captured' : answers[field.id]}`);
}

module.exports = { evaluationForm, auditForm, validateAnswers, formNotes };
