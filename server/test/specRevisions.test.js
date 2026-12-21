'use strict';
/**
 * Part specs across form revisions (services/specRevisions.js):
 *  - a new revision gets the specs whose points are unchanged
 *  - points whose definition, location or requirement changed are listed for
 *    review, never copied; points the revision dropped are reported
 *  - specs the new revision already has are never replaced
 *  - the earlier revision's specs, and inspections on it, are untouched
 */

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const crypto = require('node:crypto');

const { db } = require('./helpers/testEnv');
const { errorHandler } = require('../middleware/error');
const partSpecsRoutes = require('../routes/part-specs');
const adminRoutes = require('../routes/admin');
const { findPartSpec } = require('../services/dimensionalEvaluation');

const ADMIN = { id: 'u-rev-admin', name: 'Rae Revision', role: 'admin' };
const INSPECTOR = { id: 'u-rev-insp', name: 'Ike Inspector', role: 'inspector' };
for (const u of [ADMIN, INSPECTOR]) {
  db.run('INSERT OR IGNORE INTO users (id, name, email, role) VALUES (?, ?, ?, ?)', [u.id, u.name, `${u.id}@example.test`, u.role]);
}

let server;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = req.headers['x-test-user'] === 'inspector' ? INSPECTOR : ADMIN; next(); });
  app.use('/api/part-specs', partSpecsRoutes);
  app.use('/api/admin', adminRoutes);
  app.use(errorHandler);
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, { as = 'admin', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-test-user': as },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const REV_A_SECTIONS = {
  dimensional: { title: 'C. DIMENSIONAL', section_type: 'dimensional', items: [
    { id: 1, measurement: 'Bore Diameter', location: 'Top', spec: '' },
    { id: 2, measurement: 'Overall Length', location: '', spec: '10.00 ±0.05 mm' },
    { id: 3, measurement: 'Flatness', location: '', spec: '' },
    { id: 4, measurement: 'Runout', location: 'Journal 1', spec: '' },
    { id: 5, measurement: 'Retired Point', location: '', spec: '' },
  ] },
};
const REV_B_SECTIONS = {
  dimensional: { title: 'C. DIMENSIONAL', section_type: 'dimensional', items: [
    { id: 1, measurement: 'Bore Diameter', location: 'Top', spec: '' },            // unchanged
    { id: 2, measurement: 'Overall Length', location: '', spec: '10.00 ±0.03 mm' }, // requirement revised
    { id: 3, measurement: 'Surface Flatness', location: '', spec: '' },             // renamed
    { id: 4, measurement: 'Runout', location: 'Journal 2', spec: '' },              // moved
    { id: 6, measurement: 'New Point', location: '', spec: '' },                    // new
  ] },
};
const SPEC = (min, max) => ({ type: 'limits', min, max, unit: 'in' });

function addTemplate(formNo, sections, { revision = 'A', version = 1, active = 1 } = {}) {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO inspection_templates (id, component_type, form_no, revision, title, form_type, disposition_type, header_schema, sections, active, version, created_at)
     VALUES (?, 'test_rev_part', ?, ?, ?, 'iqi_standard', 'pass_fail', '[]', ?, ?, ?, ?)`,
    [id, formNo, revision, `PDI Incoming Quality Inspection — Test Rev ${formNo}`, JSON.stringify(sections), active, version,
      new Date(Date.now() + version * 1000).toISOString()]
  );
  return id;
}
function addSpec(templateId, partNumber, specData, extra = {}) {
  const id = crypto.randomUUID();
  db.run(`INSERT INTO part_specs (id, template_id, part_number, description, product_family, spec_data) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, templateId, partNumber, extra.description || 'Test part', extra.product_family || null, JSON.stringify(specData)]);
  return id;
}
const specsOn = (templateId) => Object.fromEntries(
  db.all('SELECT part_number, spec_data FROM part_specs WHERE template_id = ?', [templateId]).map(r => [r.part_number, JSON.parse(r.spec_data)])
);
const snapshotRows = (templateId) => JSON.stringify(db.all('SELECT * FROM part_specs WHERE template_id = ? ORDER BY id', [templateId]));

function setUpForm() {
  const formNo = `TEST-REV-${crypto.randomUUID().slice(0, 6)}`;
  const revA = addTemplate(formNo, REV_A_SECTIONS);
  const full = {
    'dimensional.1': SPEC('2.000', '2.002'), 'dimensional.2': SPEC('9.95', '10.05'),
    'dimensional.3': SPEC('0', '0.002'), 'dimensional.4': SPEC('0', '0.001'), 'dimensional.5': SPEC('1', '2'),
  };
  addSpec(revA, `${formNo}-P1`, full, { product_family: 'Test family' });
  addSpec(revA, `${formNo}-P2`, { 'dimensional.1': SPEC('3.000', '3.002') });
  addSpec(revA, `${formNo}-P3`, { 'dimensional.1': SPEC('4.000', '4.002') });
  addSpec(revA, `${formNo}-EMPTY`, {});
  return { formNo, revA, full };
}

test('a new form revision gets the unchanged points; the rest are listed, never copied', async () => {
  const { formNo, revA, full } = setUpForm();
  const revABefore = snapshotRows(revA);

  const created = await call('POST', `/api/admin/templates/${revA}/version`, { body: { revision: 'B', sections: REV_B_SECTIONS } });
  assert.strictEqual(created.status, 201);
  const revB = created.body.template.id;
  assert.strictEqual(created.body.spec_carry_forward.parts_updated, 3);
  assert.strictEqual(created.body.spec_carry_forward.points_copied, 3);
  assert.strictEqual(created.body.spec_carry_forward.points_to_review, 3);

  const onB = specsOn(revB);
  assert.deepStrictEqual(onB[`${formNo}-P1`], { 'dimensional.1': full['dimensional.1'] }, 'only the unchanged point');
  assert.deepStrictEqual(onB[`${formNo}-P2`], { 'dimensional.1': SPEC('3.000', '3.002') });
  assert.ok(!(`${formNo}-EMPTY` in onB), 'a part with no specs gets no row');
  const p1 = db.get('SELECT description, product_family FROM part_specs WHERE template_id = ? AND part_number = ?', [revB, `${formNo}-P1`]);
  assert.strictEqual(p1.product_family, 'Test family', 'description and family come along');

  assert.strictEqual(snapshotRows(revA), revABefore, 'Rev A specs are untouched');
  assert.deepStrictEqual(findPartSpec(revA, `${formNo}-P1`).spec_data, full, 'Rev A inspections are judged as before');

  const review = await call('GET', `/api/part-specs/revision-review?template_id=${revB}`);
  const part = review.body.forms[0].parts.find(p => p.part_number === `${formNo}-P1`);
  assert.strictEqual(part.status, 'needs_review');
  assert.deepStrictEqual(part.review.map(r => [r.key, r.reason]), [
    ['dimensional.2', 'requirement_changed'],
    ['dimensional.3', 'point_changed'],
    ['dimensional.4', 'location_changed'],
  ]);
  assert.deepStrictEqual(part.removed.map(r => r.key), ['dimensional.5']);
  assert.match(part.review[0].detail, /10\.00 ±0\.05 mm.*10\.00 ±0\.03 mm/);
  assert.strictEqual(part.review[0].value_text.length > 0, true, 'the earlier value is shown for the reviewer');
  assert.strictEqual(review.body.forms[0].parts.find(p => p.part_number === `${formNo}-P2`).status, 'up_to_date');
});

test('a review item clears once the new revision has its own spec for that point', async () => {
  const { formNo, revA } = setUpForm();
  const revB = (await call('POST', `/api/admin/templates/${revA}/version`, { body: { revision: 'B', sections: REV_B_SECTIONS } })).body.template.id;
  const row = db.get('SELECT id, spec_data FROM part_specs WHERE template_id = ? AND part_number = ?', [revB, `${formNo}-P1`]);
  const next = { ...JSON.parse(row.spec_data), 'dimensional.2': { type: 'limits', min: '9.97', max: '10.03', unit: 'mm' } };
  assert.strictEqual((await call('PATCH', `/api/part-specs/${row.id}`, { body: { spec_data: next } })).status, 200);

  const part = (await call('GET', `/api/part-specs/revision-review?template_id=${revB}`)).body.forms[0].parts
    .find(p => p.part_number === `${formNo}-P1`);
  assert.deepStrictEqual(part.review.map(r => r.key), ['dimensional.3', 'dimensional.4']);
  assert.deepStrictEqual(part.resolved.map(r => r.key), ['dimensional.2']);
});

test('specs the current revision already has are kept, and bringing forward twice changes nothing more', async () => {
  const { formNo, revA } = setUpForm();
  // A revision created outside the app (a migration) gets no specs on its own.
  const revB = addTemplate(formNo, REV_B_SECTIONS, { revision: 'B', version: 2 });
  db.run('UPDATE inspection_templates SET active = 0 WHERE id = ?', [revA]);
  addSpec(revB, `${formNo}-P3`, { 'dimensional.1': SPEC('4.100', '4.102') });

  const review = (await call('GET', `/api/part-specs/revision-review?template_id=${revB}`)).body.forms[0];
  const byPn = Object.fromEntries(review.parts.map(p => [p.part_number, p]));
  assert.strictEqual(byPn[`${formNo}-P2`].status, 'ready');
  assert.deepStrictEqual(byPn[`${formNo}-P3`].kept.map(k => [k.key, k.current_text.length > 0]), [['dimensional.1', true]]);
  assert.strictEqual(byPn[`${formNo}-P3`].status, 'up_to_date');

  // One part at a time, matched case-insensitively.
  const one = await call('POST', '/api/part-specs/revision-carry-forward', { body: { template_id: revB, part_numbers: [`${formNo}-p2`.toLowerCase()] } });
  assert.strictEqual(one.status, 200);
  assert.deepStrictEqual(one.body.results.map(r => [r.part_number, r.applied, r.created]), [[`${formNo}-P2`, 1, true]]);
  assert.ok(!(`${formNo}-P1` in specsOn(revB)), 'other parts are left for later');

  const all = await call('POST', '/api/part-specs/revision-carry-forward', { body: { template_id: revB } });
  assert.strictEqual(all.body.results.find(r => r.part_number === `${formNo}-P1`).applied, 1);
  assert.deepStrictEqual(specsOn(revB)[`${formNo}-P3`], { 'dimensional.1': SPEC('4.100', '4.102') }, 'its own value is kept');

  const before = snapshotRows(revB);
  const again = await call('POST', '/api/part-specs/revision-carry-forward', { body: { template_id: revB } });
  assert.ok(again.body.results.every(r => r.applied === 0));
  assert.strictEqual(snapshotRows(revB), before);
});

test('rows on a retired revision are not offered as family members', async () => {
  const { formNo, revA } = setUpForm();
  const revB = (await call('POST', `/api/admin/templates/${revA}/version`, { body: { revision: 'B', sections: REV_B_SECTIONS } })).body.template.id;
  const source = db.get('SELECT id FROM part_specs WHERE template_id = ? AND part_number = ?', [revB, `${formNo}-P2`]);
  const family = await call('GET', `/api/part-specs/${source.id}/family`);
  assert.strictEqual(family.status, 200);
  const retiredIds = new Set(db.all('SELECT id FROM part_specs WHERE template_id = ?', [revA]).map(r => r.id));
  assert.ok(family.body.candidates.every(c => !retiredIds.has(c.id)), 'no Rev A rows');
});

test('only administrators and QC managers review or bring specs forward', async () => {
  const { revA } = setUpForm();
  assert.strictEqual((await call('GET', '/api/part-specs/revision-review', { as: 'inspector' })).status, 403);
  assert.strictEqual((await call('POST', '/api/part-specs/revision-carry-forward', { as: 'inspector', body: { template_id: revA } })).status, 403);
  assert.strictEqual((await call('POST', '/api/part-specs/revision-carry-forward', { body: {} })).status, 400);
  assert.strictEqual((await call('POST', '/api/part-specs/revision-carry-forward', { body: { template_id: revA, part_numbers: 'x' } })).status, 400);
  assert.strictEqual((await call('GET', `/api/part-specs/revision-review?template_id=${crypto.randomUUID()}`)).status, 404);
});

test('the review lists every active form with specs on an earlier revision', async () => {
  const { formNo, revA } = setUpForm();
  const revB = addTemplate(formNo, REV_B_SECTIONS, { revision: 'B', version: 2 });
  db.run('UPDATE inspection_templates SET active = 0 WHERE id = ?', [revA]);
  const all = await call('GET', '/api/part-specs/revision-review');
  const form = all.body.forms.find(f => f.template_id === revB);
  assert.ok(form, 'listed without naming the form');
  assert.deepStrictEqual(form.earlier.map(e => e.revision), ['A']);
});
