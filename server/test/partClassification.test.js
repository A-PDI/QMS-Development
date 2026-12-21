'use strict';
/**
 * Reading a part description to find its inspection form
 * (services/partClassification.js): abbreviations, whole-word matching,
 * conflicting and unsupported components, the catalogue decision rules and
 * the Excel import's Product Type column.
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  classify, classifyProductType, findMentions, buildVocabulary, normalizeText, partNumberKey,
  activeTemplateForForm, MISC_FORM_NO,
} = require('../services/partClassification');

// The seeded forms, plus a retired revision and a retired form.
const FORMS = [
  ['piston', 'PDI-IQI-001', 'Piston'], ['cylinder_liner', 'PDI-IQI-002', 'Cylinder Liner'],
  ['piston_pin', 'PDI-IQI-003', 'Piston Pin'], ['piston_ring', 'PDI-IQI-004', 'Piston Ring'],
  ['cylinder_head', 'PDI-IQI-005', 'Cylinder Head'], ['camshaft', 'PDI-IQI-007', 'Camshaft'],
  ['radiator', 'PDI-IQI-008', 'Radiator'], ['clutch', 'PDI-IQI-009', 'Clutch'],
  ['oil_cooler', 'PDI-IQI-010', 'Oil Cooler'], ['turbocharger', 'PDI-IQI-011', 'Turbocharger'],
  ['fuel_injector', 'PDI-IQI-012', 'Fuel Injector'], ['cylinder_block', 'PDI-IQI-013', 'Cylinder Block'],
  ['crankshaft', 'PDI-IQI-014', 'Crankshaft'], ['dampener', 'PDI-IQI-015', 'Dampener'],
  ['exhaust_manifold_spacer', 'PDI-IQI-016', 'Exhaust Manifold Spacer'], ['piston_oiler', 'PDI-IQI-017', 'Piston Oiler'],
  ['piston_oiler_bolt', 'PDI-IQI-018', 'Piston Oiler Bolt'], ['rocker_shaft', 'PDI-IQI-019', 'Rocker Shaft'],
  ['connecting_rod_bearing', 'PDI-IQI-020', 'Connecting Rod Bearing'], ['spacer_plate', 'PDI-IQI-021', 'Spacer Plate'],
  ['thermostat', 'PDI-IQI-022', 'Thermostat'], ['thrust_washer', 'PDI-IQI-023', 'Thrust Washer'],
  ['water_pump', 'PDI-IQI-024', 'Water Pump'], ['flywheel', 'PDI-IQI-025', 'Flywheel'],
  ['stud_kit', 'PDI-IQI-026', 'Stud Kit'], ['main_bearing', 'PDI-IQI-027', 'Main Bearing (Shell Half)'],
  ['cam_bearing', 'PDI-IQI-028', 'Cam Bearing (Bushing / Sleeve)'], ['connecting_rod', 'PDI-IQI-029', 'Connecting Rod'],
];
const tpl = (component_type, form_no, name, extra = {}) => ({
  id: `${form_no}${extra.revision ? `-${extra.revision}` : ''}`,
  component_type, form_no, title: `PDI Incoming Quality Inspection — ${name}`,
  revision: '', active: 1, version: 1, created_at: '2026-06-15 19:52:21', ...extra,
});
const TEMPLATES = [
  ...FORMS.map(([c, f, n]) => tpl(c, f, n)).filter(t => t.form_no !== 'PDI-IQI-005'),
  tpl('cylinder_head', 'PDI-IQI-005', 'Cylinder Head', { revision: 'A', active: 0, version: 1, created_at: '2026-04-15 03:46:33' }),
  tpl('cylinder_head', 'PDI-IQI-005', 'Cylinder Head', { revision: 'B', active: 1, version: 2, created_at: '2026-06-15T19:52:21.404Z' }),
  tpl('cylinder_head', 'PDI-IQI-006', 'Cylinder Head Dimensional', { active: 0 }),
  tpl('miscellaneous', MISC_FORM_NO, 'Miscellaneous'),
];
const byForm = (formNo) => activeTemplateForForm(TEMPLATES, formNo);

const run = (description, catalogue = [], templates = TEMPLATES) =>
  classify({ description, templates, catalogueTemplates: catalogue.map(f => activeTemplateForForm(templates, f)) });
const forms = (r) => r.candidates.map(c => c.form_no);

function assertLoads(description, formNo, msg) {
  const r = run(description);
  assert.strictEqual(r.status, 'matched', `${msg || description}: expected ${formNo}, got ${r.reason} ${forms(r)}`);
  assert.strictEqual(r.template.form_no, formNo, msg || description);
}
function assertPrompts(description, expectedForms, { misc = false, catalogue = [] } = {}) {
  const r = run(description, catalogue);
  assert.strictEqual(r.status, 'prompt', `${description} must ask, got ${r.template?.form_no}`);
  assert.strictEqual(r.template, null, `${description}: nothing is preselected`);
  assert.deepStrictEqual(forms(r), expectedForms, `${description}: suggested forms`);
  assert.strictEqual(r.suggest_misc, misc, `${description}: Miscellaneous suggested`);
  assert.ok(r.message, `${description}: the reason is explained`);
  return r;
}

// ── Normalisation ───────────────────────────────────────────────────────────

test('capitalisation, punctuation and spacing are normalised', () => {
  assert.strictEqual(normalizeText('  Cyl.Hd —  Stage-1 '), 'CYL HD STAGE 1');
  assert.strictEqual(normalizeText("Injector's O-Ring"), 'INJECTORS O RING');
  for (const d of ['Cylinder Head', 'CYLINDER HEAD', 'cylinder   head', 'Cyl. Head', 'CYL-HD', 'cyl.hd', 'Cyl/Hd']) {
    assertLoads(d, 'PDI-IQI-005');
  }
});

test('part numbers are compared trimmed and case-insensitively', () => {
  assert.strictEqual(partNumberKey('  ab-123x '), 'AB-123X');
  assert.strictEqual(partNumberKey(null), '');
});

// ── Unambiguous descriptions ────────────────────────────────────────────────

test('a description naming one component loads its form', () => {
  assertLoads('Cummins ISX Cylinder Head', 'PDI-IQI-005');
  assertLoads('CAT C15 Cylinder Head - Stage 1', 'PDI-IQI-005');
  assertLoads('PDI Turbocharger Assy', 'PDI-IQI-011');
  assertLoads('Detroit DD15 Fuel Injector', 'PDI-IQI-012');
  assertLoads('Exhaust Manifold Spacer', 'PDI-IQI-016');
  assertLoads('Rocker Arm Shaft', 'PDI-IQI-019');
  assertLoads('Head Stud Kit', 'PDI-IQI-026');
});

test('compound component names are one component, not their parts', () => {
  assertLoads('Piston Pin', 'PDI-IQI-003', 'Piston Pin is not also a Piston');
  assertLoads('Piston Ring Set', 'PDI-IQI-004', 'Piston Ring is not also a Piston');
  assertLoads('Cam Bearing', 'PDI-IQI-028', 'Cam Bearing is not also a Camshaft');
  assertLoads('Connecting Rod', 'PDI-IQI-029', 'Connecting Rod is not the Connecting Rod Bearing form');
  assertLoads('Connecting Rod Bearing', 'PDI-IQI-020');
  assertLoads('Main Bearing', 'PDI-IQI-027');
  assertLoads('Piston Oiler Bolt', 'PDI-IQI-018', 'Piston Oiler Bolt is not a Piston or a Piston Oiler');
  assertLoads('Oil Cooler', 'PDI-IQI-010');
  assertLoads('Spacer Plate', 'PDI-IQI-021');
});

test('common abbreviations and synonyms are recognised', () => {
  assertLoads('INJ', 'PDI-IQI-012');
  assertLoads('Cummins INJ.', 'PDI-IQI-012');
  assertLoads('Injectors', 'PDI-IQI-012');
  assertLoads('TURBO', 'PDI-IQI-011');
  assertLoads('CONN-ROD', 'PDI-IQI-029');
  assertLoads('Con Rod', 'PDI-IQI-029');
  assertLoads('CONROD', 'PDI-IQI-029');
  assertLoads('Con Rod Brg', 'PDI-IQI-020');
  assertLoads('ROD BRGS', 'PDI-IQI-020');
  assertLoads('MAIN BRG', 'PDI-IQI-027');
  assertLoads('T-STAT', 'PDI-IQI-022');
  assertLoads('WTR PUMP', 'PDI-IQI-024');
  assertLoads('Vibration Damper', 'PDI-IQI-015');
  assertLoads('Fly Wheel', 'PDI-IQI-025');
  assertLoads('CAM SHAFT', 'PDI-IQI-007');
  assertLoads('Crank', 'PDI-IQI-014');
  assertLoads('Cyl Liner', 'PDI-IQI-002');
  assertLoads('Wrist Pin', 'PDI-IQI-003');
  // HD alone means heavy duty as often as head: only CYL HD is a cylinder head.
  assertLoads('HD Clutch', 'PDI-IQI-009');
});

test('the words that matched are reported in the description’s own spelling', () => {
  const r = run('PDI Cummins INJ Cam');
  const injector = r.candidates.find(c => c.form_no === 'PDI-IQI-012');
  assert.deepStrictEqual(injector.matched_words, ['INJ']);
  assert.deepStrictEqual(r.candidates.find(c => c.form_no === 'PDI-IQI-007').matched_words, ['Cam']);
});

// ── Conflicting keywords ────────────────────────────────────────────────────

test('a description naming two components asks instead of picking one', () => {
  assertPrompts('PDI Cummins Injector Cam', ['PDI-IQI-007', 'PDI-IQI-012']);
  assertPrompts('Injector Cam Cummins PDI', ['PDI-IQI-007', 'PDI-IQI-012']);
  assertPrompts('Piston w/ Pin & Rings', ['PDI-IQI-001', 'PDI-IQI-003', 'PDI-IQI-004']);
  assertPrompts('Turbo Oil Cooler', ['PDI-IQI-010', 'PDI-IQI-011']);
});

test('a word several forms share never selects one of them', () => {
  assertPrompts('Bearing', ['PDI-IQI-020', 'PDI-IQI-027', 'PDI-IQI-028']);
  assertPrompts('Sleeve', ['PDI-IQI-002', 'PDI-IQI-028']);
  assertPrompts('Spacer', ['PDI-IQI-016', 'PDI-IQI-021']);
  assertPrompts('Rod', ['PDI-IQI-029']);
  assertPrompts('STD Bearing, Main', ['PDI-IQI-020', 'PDI-IQI-027', 'PDI-IQI-028']);
});

// ── Unsupported components ──────────────────────────────────────────────────

test('components with no form never load the form of the part they belong to', () => {
  const cases = [
    'Injector Gasket', 'INJ Gasket', 'Injector O-Ring', 'Injector Sleeve', 'Injector Nozzle', 'Camshaft Seal',
    'Turbo Gasket', 'Cylinder Head Gasket', 'Head Gasket', 'Valve Guide', 'Valve Seat', 'Bearing Spacer',
    'Injector Hold Down', 'Fuel Injector Nozzle', 'Cam Seal', 'Turbocharger Gasket', 'Main Bearing Cap',
  ];
  for (const d of cases) {
    const r = assertPrompts(d, [], { misc: true });
    assert.strictEqual(r.reason, 'unsupported_component', d);
    assert.ok(r.mentions.every(m => m.kind === 'unsupported'), `${d}: read as one unsupported component`);
  }
});

test('a related form is suggested for an unsupported component, never loaded', () => {
  const r = assertPrompts('Piston Cooling Nozzle', ['PDI-IQI-017'], { misc: true });
  assert.deepStrictEqual(r.candidates[0].sources, ['related']);
  assert.ok(!forms(r).includes('PDI-IQI-001'), 'not the Piston form');
});

test('an unsupported word written before its component still asks', () => {
  assertPrompts('GASKET, INJECTOR', ['PDI-IQI-012'], { misc: true });
  assertPrompts('Clutch Spring', ['PDI-IQI-009'], { misc: true });
});

// ── Word boundaries and no match ────────────────────────────────────────────

test('words never match inside other words', () => {
  for (const d of ['Pinion', 'Camera', 'Product', 'Headlamp', 'Blocker', 'Turbot', 'Pistonless']) {
    const r = run(d);
    assert.strictEqual(r.status, 'prompt', d);
    assert.strictEqual(r.reason, 'no_match', `${d} must not match a component`);
    assert.deepStrictEqual(forms(r), [], d);
  }
  assert.strictEqual(run('Spring').candidates.length, 0, 'SPRING is not a piston RING');
});

test('a description with nothing recognised asks with no suggestions', () => {
  for (const d of ['', null, undefined, '   ', 'PDI Cummins 6.7L', 'ABC-123']) {
    const r = run(d);
    assert.strictEqual(r.status, 'prompt');
    assert.strictEqual(r.reason, 'no_match');
    assert.deepStrictEqual(r.candidates, []);
    assert.strictEqual(r.suggest_misc, false);
  }
});

// ── The catalogue ───────────────────────────────────────────────────────────

test('catalogue type with no identifiable component in the description loads the catalogue form', () => {
  for (const d of ['', 'PDI Cummins 6.7L', 'Stage 2']) {
    const r = run(d, ['PDI-IQI-007']);
    assert.strictEqual(r.status, 'matched');
    assert.strictEqual(r.source, 'catalogue');
    assert.strictEqual(r.template.form_no, 'PDI-IQI-007');
  }
});

test('catalogue type and description that agree load the form', () => {
  const r = run('CAT C15 Cylinder Head', ['PDI-IQI-005']);
  assert.strictEqual(r.status, 'matched');
  assert.strictEqual(r.source, 'catalogue_and_description');
  assert.strictEqual(r.template.form_no, 'PDI-IQI-005');
  // A shared word is consistent with the catalogue's form.
  const generic = run('Bearing, STD', ['PDI-IQI-027']);
  assert.strictEqual(generic.status, 'matched');
  assert.strictEqual(generic.template.form_no, 'PDI-IQI-027');
});

test('catalogue type that conflicts with the description asks', () => {
  const r = assertPrompts('Connecting Rod', ['PDI-IQI-020', 'PDI-IQI-029'], { catalogue: ['PDI-IQI-020'] });
  assert.strictEqual(r.reason, 'catalogue_conflict');
  assert.deepStrictEqual(r.candidates.find(c => c.form_no === 'PDI-IQI-020').sources, ['catalogue']);
  assert.deepStrictEqual(r.candidates.find(c => c.form_no === 'PDI-IQI-029').sources, ['description']);
  // Agreeing with one component is not enough when the description names another.
  assertPrompts('PDI Cummins Injector Cam', ['PDI-IQI-007', 'PDI-IQI-012'], { catalogue: ['PDI-IQI-012'] });
  // An unsupported component conflicts with the catalogue's form.
  assertPrompts('Injector Gasket', ['PDI-IQI-012'], { catalogue: ['PDI-IQI-012'], misc: true });
});

test('several catalogue forms for one part number ask, even when the description agrees with one', () => {
  const r = assertPrompts('Camshaft', ['PDI-IQI-007', 'PDI-IQI-012'], { catalogue: ['PDI-IQI-012', 'PDI-IQI-007'] });
  assert.strictEqual(r.reason, 'catalogue_multiple');
  // Two catalogue rows on two revisions of the same form are one form.
  const sameForm = classify({
    description: '', templates: TEMPLATES,
    catalogueTemplates: [byForm('PDI-IQI-005'), byForm('PDI-IQI-005')],
  });
  assert.strictEqual(sameForm.status, 'matched');
  assert.strictEqual(sameForm.template.form_no, 'PDI-IQI-005');
});

// ── Order never decides ─────────────────────────────────────────────────────

test('results do not depend on word order or on the order forms arrive in', () => {
  const shuffled = [...TEMPLATES].reverse();
  const rotated = [...TEMPLATES.slice(9), ...TEMPLATES.slice(0, 9)];
  for (const d of ['PDI Cummins Injector Cam', 'Injector Gasket', 'Piston w/ Pin & Rings', 'Bearing', 'Cummins ISX Cylinder Head']) {
    const a = classify({ description: d, templates: TEMPLATES });
    assert.deepStrictEqual(classify({ description: d, templates: shuffled }), a, `${d}: reversed templates`);
    assert.deepStrictEqual(classify({ description: d, templates: rotated }), a, `${d}: rotated templates`);
  }
  const a = run('Cam Injector', ['PDI-IQI-012', 'PDI-IQI-007']);
  const b = run('Injector Cam', ['PDI-IQI-007', 'PDI-IQI-012']);
  assert.deepStrictEqual(forms(a), forms(b));
  assert.strictEqual(a.reason, b.reason);
});

// ── Forms and revisions ─────────────────────────────────────────────────────

test('only active forms are offered, at their newest revision', () => {
  const r = run('Cylinder Head');
  assert.strictEqual(r.template.id, 'PDI-IQI-005-B', 'Rev B, not the retired Rev A or PDI-IQI-006');
});

test('a component whose forms are all retired is treated as having no form', () => {
  const noTurbo = TEMPLATES.map(t => (t.form_no === 'PDI-IQI-011' ? { ...t, active: 0 } : t));
  const r = classify({ description: 'Turbocharger', templates: noTurbo });
  assert.strictEqual(r.status, 'prompt');
  assert.strictEqual(r.reason, 'unsupported_component');
  assert.strictEqual(r.suggest_misc, true);
});

test('two active forms for one component type ask which one', () => {
  const twoHeads = TEMPLATES.map(t => (t.form_no === 'PDI-IQI-006' ? { ...t, active: 1 } : t));
  const r = classify({ description: 'Cylinder Head', templates: twoHeads });
  assert.strictEqual(r.status, 'prompt');
  assert.strictEqual(r.reason, 'multiple_forms');
  assert.deepStrictEqual(forms(r), ['PDI-IQI-005', 'PDI-IQI-006']);
});

test('forms built later are recognised from their component type and title', () => {
  const custom = [...TEMPLATES, tpl('egr_cooler', 'PDI-IQI-030', 'EGR Cooler'), tpl('gasket', 'PDI-IQI-031', 'Gasket')];
  assert.strictEqual(classify({ description: 'Cummins EGR Cooler', templates: custom }).template.form_no, 'PDI-IQI-030');
  const gasket = classify({ description: 'Gasket', templates: custom });
  assert.strictEqual(gasket.status, 'matched', 'a Gasket form makes GASKET a supported component');
  assert.strictEqual(gasket.template.form_no, 'PDI-IQI-031');
  // Without the custom forms the same words have no form.
  assert.strictEqual(run('Cummins EGR Cooler').reason, 'unsupported_component');
});

test('the Miscellaneous base form is never matched from a description', () => {
  const r = run('Miscellaneous');
  assert.strictEqual(r.status, 'prompt');
  assert.ok(!forms(r).includes(MISC_FORM_NO));
});

test('the vocabulary is rebuilt per call and shared tables are never changed', () => {
  const before = JSON.stringify(buildVocabulary(TEMPLATES).entries.get('GASKET'));
  classify({ description: 'Gasket', templates: [...TEMPLATES, tpl('gasket', 'PDI-IQI-031', 'Gasket')] });
  assert.strictEqual(JSON.stringify(buildVocabulary(TEMPLATES).entries.get('GASKET')), before);
  assert.deepStrictEqual(findMentions('INJ Gasket', buildVocabulary(TEMPLATES)).map(m => m.label), ['Injector Gasket']);
});

// ── Excel import: Product Type ──────────────────────────────────────────────

test('import: exact form numbers and form names match active forms only', () => {
  const cases = [
    ['PDI-IQI-005', 'PDI-IQI-005', 'form_no'], ['pdi-iqi-012', 'PDI-IQI-012', 'form_no'],
    ['Cylinder Head', 'PDI-IQI-005', 'name'], ['connecting rod', 'PDI-IQI-029', 'name'],
    ['Main Bearing (Shell Half)', 'PDI-IQI-027', 'name'], ['Main Bearing', 'PDI-IQI-027', 'name'],
    ['PDI Incoming Quality Inspection — Clutch', 'PDI-IQI-009', 'name'],
  ];
  for (const [cell, formNo, method] of cases) {
    const r = classifyProductType(cell, TEMPLATES);
    assert.strictEqual(r.status, 'matched', cell);
    assert.strictEqual(r.template.form_no, formNo, cell);
    assert.strictEqual(r.method, method, cell);
  }
  assert.strictEqual(classifyProductType('PDI-IQI-005', TEMPLATES).template.id, 'PDI-IQI-005-B', 'never the retired Rev A');
});

test('import: abbreviations and synonyms match whole words', () => {
  for (const [cell, formNo] of [['Cyl Head', 'PDI-IQI-005'], ['INJ', 'PDI-IQI-012'], ['Turbo', 'PDI-IQI-011'], ['Con Rod', 'PDI-IQI-029'], ['T-Stat', 'PDI-IQI-022']]) {
    const r = classifyProductType(cell, TEMPLATES);
    assert.strictEqual(r.status, 'matched', cell);
    assert.strictEqual(r.template.form_no, formNo, cell);
    assert.strictEqual(r.method, 'synonym', cell);
  }
});

test('import: cells that matched by substring before are now ambiguous or unmatched, not guessed', () => {
  const expect = {
    Rod: 'ambiguous', Bearing: 'ambiguous', Spacer: 'ambiguous', 'Injector Cam': 'ambiguous',
    Oil: 'unmatched', Gasket: 'unmatched', Head2: 'unmatched',
  };
  for (const [cell, status] of Object.entries(expect)) {
    const r = classifyProductType(cell, TEMPLATES);
    assert.strictEqual(r.status, status, `${cell}: ${r.reason}`);
    assert.strictEqual(r.template, null, cell);
    assert.ok(r.reason, `${cell}: a reason is given`);
  }
  assert.deepStrictEqual(classifyProductType('Bearing', TEMPLATES).candidates.map(c => c.form_no), ['PDI-IQI-020', 'PDI-IQI-027', 'PDI-IQI-028']);
});

test('import: blank, retired and Miscellaneous product types are reported', () => {
  assert.match(classifyProductType('', TEMPLATES).reason, /blank/);
  assert.match(classifyProductType('PDI-IQI-006', TEMPLATES).reason, /not active/);
  assert.match(classifyProductType('PDI-IQI-MISC', TEMPLATES).reason, /Miscellaneous/);
  for (const cell of ['', 'PDI-IQI-006', 'PDI-IQI-MISC']) assert.strictEqual(classifyProductType(cell, TEMPLATES).status, 'unmatched');
});
