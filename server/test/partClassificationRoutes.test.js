'use strict';
/**
 * /api/part-classifications — confirmed inspection types for part numbers.
 *
 *  - a confirmed type is used for every user and never re-read from the
 *    description; it is never overwritten by a second confirmation
 *  - only administrators and QC managers correct or remove one, with a reason,
 *    and every change is kept in the history
 *  - corrections never change existing inspections
 *  - confirmations survive form revisions, catalogue edits and retired forms
 */

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const crypto = require('node:crypto');

const { db } = require('./helpers/testEnv');
const { errorHandler } = require('../middleware/error');
const classificationRoutes = require('../routes/part-classifications');
const inspectionsRoutes = require('../routes/inspections');
const partSpecsRoutes = require('../routes/part-specs');
const adminRoutes = require('../routes/admin');
const { applyMigrations } = require('../db/migrations');

const USERS = {
  inspector: { id: 'u-pc-insp', name: 'Ivy Inspector', role: 'inspector', permissions: null },
  inspector2: { id: 'u-pc-insp2', name: 'Ira Inspector', role: 'inspector', permissions: null },
  restricted: { id: 'u-pc-restr', name: 'Rory Restricted', role: 'inspector', permissions: JSON.stringify({ tabs: ['dashboard', 'inspections'] }) },
  qc: { id: 'u-pc-qc', name: 'Quinn QC', role: 'qc_manager', permissions: null },
  admin: { id: 'u-pc-admin', name: 'Ada Admin', role: 'admin', permissions: null },
};
for (const u of Object.values(USERS)) {
  db.run('INSERT OR IGNORE INTO users (id, name, email, role, permissions) VALUES (?, ?, ?, ?, ?)',
    [u.id, u.name, `${u.id}@example.test`, u.role, u.permissions]);
}

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, res, next) => { req.user = USERS[req.headers['x-test-user']] || USERS.inspector; next(); });
  a.use('/api/part-classifications', classificationRoutes);
  a.use('/api/inspections', inspectionsRoutes);
  a.use('/api/part-specs', partSpecsRoutes);
  a.use('/api/admin', adminRoutes);
  a.use(errorHandler);
  return a;
}

let server;
let base;
test.before(async () => {
  server = await new Promise((resolve) => { const s = app().listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, { as = 'inspector', body, query } = {}) {
  const url = `${base}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': as },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const resolve = (part_number, description = '', as = 'inspector') =>
  call('GET', '/api/part-classifications/resolve', { as, query: { part_number, description } });
const confirm = (part_number, form_no, as = 'inspector', description = '') =>
  call('POST', '/api/part-classifications', { as, body: { part_number, form_no, description } });

const templateFor = (formNo) => db.get(
  'SELECT * FROM inspection_templates WHERE form_no = ? AND active = 1 ORDER BY version DESC LIMIT 1', [formNo]);
const uniquePn = (label) => `PC-${label}-${crypto.randomUUID().slice(0, 8)}`;
const snapshot = (table) => JSON.stringify(db.all(`SELECT * FROM ${table} ORDER BY id`, []));

function addCatalogue(templateId, partNumber, description) {
  const id = crypto.randomUUID();
  db.run(`INSERT INTO part_specs (id, template_id, part_number, description, spec_data) VALUES (?, ?, ?, ?, '{}')`,
    [id, templateId, partNumber, description]);
  return id;
}

// ── Resolution before anything is confirmed ─────────────────────────────────

test('an unconfirmed part with a conflicting description asks and preselects nothing', async () => {
  const r = await resolve(uniquePn('amb'), 'PDI Cummins Injector Cam');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.status, 'prompt');
  assert.strictEqual(r.body.template, null);
  assert.deepStrictEqual(r.body.candidates.map(c => c.form_no), ['PDI-IQI-007', 'PDI-IQI-012']);
  assert.strictEqual(r.body.classification, null);
  assert.ok(r.body.misc_template_id, 'the Miscellaneous form is offered');
});

test('an unambiguous description loads its form without saving anything', async () => {
  const pn = uniquePn('clear');
  const r = await resolve(pn, 'Cummins ISX Cylinder Head');
  assert.strictEqual(r.body.status, 'matched');
  assert.strictEqual(r.body.template.form_no, 'PDI-IQI-005');
  assert.strictEqual(r.body.template.id, templateFor('PDI-IQI-005').id, 'the active revision');
  assert.strictEqual(db.get('SELECT COUNT(*) AS n FROM part_classifications WHERE part_number = ?', [pn]).n, 0);
});

test('part_number is required', async () => {
  assert.strictEqual((await resolve('  ')).status, 400);
  assert.strictEqual((await confirm('', 'PDI-IQI-007')).status, 400);
});

// ── Confirming ──────────────────────────────────────────────────────────────

test('a confirmed type is used for every user and is not re-read from the description', async () => {
  const pn = uniquePn('conf');
  const created = await confirm(pn, 'PDI-IQI-007', 'inspector', 'PDI Cummins Injector Cam');
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.body.classification.form_no, 'PDI-IQI-007');
  assert.strictEqual(created.body.classification.confirmed_by_name, USERS.inspector.name);

  for (const [as, typed, description] of [
    ['inspector', pn, 'PDI Cummins Injector Cam'],
    ['inspector2', pn.toLowerCase(), 'Injector Gasket'],
    ['admin', `  ${pn}  `, ''],
  ]) {
    const r = await resolve(typed, description, as);
    assert.strictEqual(r.body.status, 'confirmed', `${as} sees the confirmed type`);
    assert.strictEqual(r.body.template.form_no, 'PDI-IQI-007');
    assert.deepStrictEqual(r.body.candidates, [], 'no prompt');
  }
  const history = db.all('SELECT action, new_form_no, actor_name FROM part_classification_history WHERE part_number = ?', [pn])
    .map(h => ({ ...h }));
  assert.deepStrictEqual(history, [{ action: 'confirmed', new_form_no: 'PDI-IQI-007', actor_name: USERS.inspector.name }]);
});

test('a second confirmation never overwrites the first', async () => {
  const pn = uniquePn('dup');
  assert.strictEqual((await confirm(pn, 'PDI-IQI-007')).status, 201);
  for (const as of ['inspector2', 'admin']) {
    const second = await confirm(pn.toUpperCase(), 'PDI-IQI-012', as);
    assert.strictEqual(second.status, 409, `${as} cannot overwrite through POST`);
    assert.strictEqual(second.body.code, 'ALREADY_CLASSIFIED');
    assert.strictEqual(second.body.classification.form_no, 'PDI-IQI-007', 'the saved type is returned');
  }
  assert.strictEqual(db.get('SELECT form_no FROM part_classifications WHERE part_number_key = ?', [pn.toUpperCase()]).form_no, 'PDI-IQI-007');
});

test('only active forms can be confirmed; Miscellaneous can', async () => {
  assert.strictEqual((await confirm(uniquePn('x'), 'PDI-IQI-006')).body.code, 'FORM_NOT_ACTIVE');
  assert.strictEqual((await confirm(uniquePn('x'), 'NOT-A-FORM')).status, 400);
  assert.strictEqual((await confirm(uniquePn('x'), '')).status, 400);
  const misc = await confirm(uniquePn('misc'), 'PDI-IQI-MISC', 'inspector', 'Injector Gasket');
  assert.strictEqual(misc.status, 201);
  assert.strictEqual(misc.body.classification.form_no, 'PDI-IQI-MISC');
});

test('a user who cannot start inspections cannot confirm', async () => {
  const r = await confirm(uniquePn('restr'), 'PDI-IQI-007', 'restricted');
  assert.strictEqual(r.status, 403);
});

// ── Corrections ─────────────────────────────────────────────────────────────

test('inspectors cannot correct, remove, list or read history', async () => {
  const pn = uniquePn('perm');
  const { body } = await confirm(pn, 'PDI-IQI-007');
  const id = body.classification.id;
  assert.strictEqual((await call('PATCH', `/api/part-classifications/${id}`, { body: { form_no: 'PDI-IQI-012', reason: 'x' } })).status, 403);
  assert.strictEqual((await call('DELETE', `/api/part-classifications/${id}`, { body: { reason: 'x' } })).status, 403);
  assert.strictEqual((await call('GET', '/api/part-classifications')).status, 403);
  assert.strictEqual((await call('GET', '/api/part-classifications/history', { query: { part_number: pn } })).status, 403);
  assert.strictEqual(db.get('SELECT form_no FROM part_classifications WHERE id = ?', [id]).form_no, 'PDI-IQI-007');
});

test('a correction needs a reason and an active form, and is recorded', async () => {
  const pn = uniquePn('corr');
  const { body } = await confirm(pn, 'PDI-IQI-012', 'inspector', 'PDI Cummins Injector Cam');
  const id = body.classification.id;
  const path = `/api/part-classifications/${id}`;

  assert.strictEqual((await call('PATCH', path, { as: 'qc', body: { form_no: 'PDI-IQI-007' } })).status, 400, 'reason required');
  assert.strictEqual((await call('PATCH', path, { as: 'qc', body: { form_no: 'PDI-IQI-006', reason: 'x' } })).status, 400, 'retired form');

  const same = await call('PATCH', path, { as: 'qc', body: { form_no: 'PDI-IQI-012', reason: 'no change' } });
  assert.strictEqual(same.body.changed, false);

  const fixed = await call('PATCH', path, { as: 'qc', body: { form_no: 'PDI-IQI-007', reason: 'It is an injector camshaft' } });
  assert.strictEqual(fixed.status, 200);
  assert.strictEqual(fixed.body.classification.form_no, 'PDI-IQI-007');
  assert.strictEqual(fixed.body.classification.source, 'admin_correction');
  assert.strictEqual(fixed.body.classification.updated_by_name, USERS.qc.name);

  assert.strictEqual((await resolve(pn, 'PDI Cummins Injector Cam')).body.template.form_no, 'PDI-IQI-007', 'used from now on');

  const history = await call('GET', '/api/part-classifications/history', { as: 'admin', query: { part_number: pn } });
  assert.deepStrictEqual(
    history.body.history.map(h => [h.action, h.old_form_no, h.new_form_no, h.reason, h.actor_name]),
    [
      ['corrected', 'PDI-IQI-012', 'PDI-IQI-007', 'It is an injector camshaft', USERS.qc.name],
      ['confirmed', null, 'PDI-IQI-012', null, USERS.inspector.name],
    ]
  );
});

test('corrections and removals never change existing inspections', async () => {
  const pn = uniquePn('hist');
  const { body } = await confirm(pn, 'PDI-IQI-012');
  const created = await call('POST', '/api/inspections', {
    body: { template_id: templateFor('PDI-IQI-012').id, part_number: pn, description: 'Injector Cam' },
  });
  assert.strictEqual(created.status, 201);
  const inspectionsBefore = snapshot('inspections');
  const specsBefore = snapshot('part_specs');

  await call('PATCH', `/api/part-classifications/${body.classification.id}`, { as: 'admin', body: { form_no: 'PDI-IQI-007', reason: 'camshaft' } });
  await call('DELETE', `/api/part-classifications/${body.classification.id}`, { as: 'admin', body: { reason: 'start over' } });

  assert.strictEqual(snapshot('inspections'), inspectionsBefore, 'inspection rows are untouched');
  assert.strictEqual(snapshot('part_specs'), specsBefore, 'part specs are untouched');
  const kept = db.get('SELECT template_id, form_no, component_type FROM inspections WHERE id = ?', [created.body.inspection.id]);
  assert.strictEqual(kept.form_no, 'PDI-IQI-012');
});

test('removing a saved type returns the part to automatic matching', async () => {
  const pn = uniquePn('rm');
  const { body } = await confirm(pn, 'PDI-IQI-007');
  const path = `/api/part-classifications/${body.classification.id}`;
  assert.strictEqual((await call('DELETE', path, { as: 'admin', body: {} })).status, 400, 'reason required');
  assert.strictEqual((await call('DELETE', path, { as: 'admin', body: { reason: 'confirmed by mistake' } })).status, 200);
  const r = await resolve(pn, 'PDI Cummins Injector Cam');
  assert.strictEqual(r.body.status, 'prompt');
  assert.strictEqual(r.body.classification, null);
  const actions = db.all('SELECT action FROM part_classification_history WHERE part_number = ? ORDER BY created_at', [pn]).map(h => h.action);
  assert.deepStrictEqual(actions, ['confirmed', 'removed']);
  assert.strictEqual((await call('DELETE', path, { as: 'admin', body: { reason: 'again' } })).status, 404);
});

test('the admin list shows saved types with their form status', async () => {
  const pn = uniquePn('list');
  await confirm(pn, 'PDI-IQI-011', 'inspector', 'Turbo');
  const r = await call('GET', '/api/part-classifications', { as: 'qc', query: { search: pn } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.classifications.length, 1);
  assert.strictEqual(r.body.classifications[0].form_active, true);
  assert.strictEqual(r.body.classifications[0].form_label, 'Turbocharger');
});

// ── Forms retired and revised ───────────────────────────────────────────────

function addTemplate(formNo, componentType, name, extra = {}) {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO inspection_templates (id, component_type, form_no, revision, title, form_type, disposition_type, header_schema, sections, active, version)
     VALUES (?, ?, ?, ?, ?, 'iqi_standard', 'pass_fail', '[]', '{}', ?, ?)`,
    [id, componentType, formNo, extra.revision || '', `PDI Incoming Quality Inspection — ${name}`, extra.active ?? 1, extra.version || 1]
  );
  return id;
}

test('a confirmed type whose form is retired asks, and only an administrator can update it', async () => {
  const formNo = `PDI-T-${crypto.randomUUID().slice(0, 6)}`;
  const templateId = addTemplate(formNo, 'egr_cooler', 'EGR Cooler');
  const pn = uniquePn('retired');
  const { body } = await confirm(pn, formNo, 'inspector', 'EGR Cooler');
  db.run('UPDATE inspection_templates SET active = 0 WHERE id = ?', [templateId]);

  const r = await resolve(pn, 'EGR Cooler');
  assert.strictEqual(r.body.status, 'prompt');
  assert.strictEqual(r.body.reason, 'saved_form_inactive');
  assert.strictEqual(r.body.template, null, 'the retired form is not loaded');
  assert.strictEqual(r.body.classification.form_no, formNo);
  assert.strictEqual(r.body.classification.form_active, false);
  assert.match(r.body.message, /no longer has an active inspection form/);
  assert.strictEqual(r.body.can_correct, false);

  assert.strictEqual((await call('PATCH', `/api/part-classifications/${body.classification.id}`, { body: { form_no: 'PDI-IQI-MISC', reason: 'x' } })).status, 403);
  const fixed = await call('PATCH', `/api/part-classifications/${body.classification.id}`, { as: 'admin', body: { form_no: 'PDI-IQI-MISC', reason: 'EGR form retired' } });
  assert.strictEqual(fixed.status, 200);
  assert.strictEqual((await resolve(pn, 'EGR Cooler')).body.status, 'confirmed');
});

test('a confirmed type follows its form to a new revision', async () => {
  const formNo = `PDI-R-${crypto.randomUUID().slice(0, 6)}`;
  const revA = addTemplate(formNo, 'flywheel', 'Flywheel', { revision: 'A' });
  const pn = uniquePn('rev');
  await confirm(pn, formNo);
  const created = await call('POST', `/api/admin/templates/${revA}/version`, { as: 'admin', body: { revision: 'B' } });
  assert.strictEqual(created.status, 201);
  const r = await resolve(pn);
  assert.strictEqual(r.body.status, 'confirmed');
  assert.strictEqual(r.body.template.id, created.body.template.id, 'the new active revision');
  assert.strictEqual(r.body.template.revision, 'B');
});

// ── The catalogue ───────────────────────────────────────────────────────────

test('a catalogue part on a retired revision loads the active revision of its form', async () => {
  const revA = db.get("SELECT id FROM inspection_templates WHERE form_no = 'PDI-IQI-005' AND active = 0 LIMIT 1", []);
  assert.ok(revA, 'the seed has a retired Rev A of PDI-IQI-005');
  const pn = uniquePn('cat-old');
  addCatalogue(revA.id, pn, 'CAT C15 Head');
  const r = await resolve(pn, '');
  assert.strictEqual(r.body.status, 'matched');
  assert.strictEqual(r.body.source, 'catalogue_and_description', 'the catalogue description is read when none is typed');
  assert.strictEqual(r.body.template.id, templateFor('PDI-IQI-005').id);
});

test('a catalogue type that conflicts with the description asks', async () => {
  const pn = uniquePn('cat-conf');
  addCatalogue(templateFor('PDI-IQI-020').id, pn, 'Connecting Rod');
  const r = await resolve(pn, 'Connecting Rod');
  assert.strictEqual(r.body.status, 'prompt');
  assert.strictEqual(r.body.reason, 'catalogue_conflict');
  assert.deepStrictEqual(r.body.candidates.map(c => c.form_no), ['PDI-IQI-020', 'PDI-IQI-029']);
});

test('several catalogue forms for one part number ask', async () => {
  const pn = uniquePn('cat-multi');
  addCatalogue(templateFor('PDI-IQI-007').id, pn, 'Injector Camshaft');
  addCatalogue(templateFor('PDI-IQI-012').id, pn, 'Injector Camshaft');
  const r = await resolve(pn, '');
  assert.strictEqual(r.body.reason, 'catalogue_multiple');
  assert.deepStrictEqual(r.body.candidates.map(c => c.form_no), ['PDI-IQI-007', 'PDI-IQI-012']);
});

test('editing the catalogue description leaves a confirmed type alone', async () => {
  const pn = uniquePn('cat-edit');
  const specId = addCatalogue(templateFor('PDI-IQI-012').id, pn, 'Fuel Injector');
  await confirm(pn, 'PDI-IQI-007', 'inspector', 'Fuel Injector');
  const edited = await call('PATCH', `/api/part-specs/${specId}`, { as: 'admin', body: { description: 'Injector Gasket' } });
  assert.strictEqual(edited.status, 200);
  const r = await resolve(pn, '');
  assert.strictEqual(r.body.status, 'confirmed');
  assert.strictEqual(r.body.template.form_no, 'PDI-IQI-007');
});

// ── Schema ──────────────────────────────────────────────────────────────────

test('the migration is recorded once and can run again safely', () => {
  const before = snapshot('part_classifications');
  applyMigrations(db);
  applyMigrations(db);
  assert.strictEqual(db.get("SELECT COUNT(*) AS n FROM schema_migrations WHERE id = 'part_classifications_v1'", []).n, 1);
  assert.strictEqual(snapshot('part_classifications'), before);
});

test('one part number holds one confirmed type, whatever its case or spacing', () => {
  const pn = uniquePn('uniq');
  const now = new Date().toISOString();
  const insert = (written) => db.run(
    `INSERT INTO part_classifications (id, part_number, part_number_key, form_no, confirmed_at, updated_at)
     VALUES (?, ?, ?, 'PDI-IQI-007', ?, ?)`,
    [crypto.randomUUID(), written, written.trim().toUpperCase(), now, now]
  );
  insert(pn);
  assert.throws(() => insert(` ${pn.toLowerCase()} `), /UNIQUE/);
});
