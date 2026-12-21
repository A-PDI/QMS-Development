'use strict';
/**
 * POST /api/part-specs/import — the Product Type column is resolved against
 * active forms only, ambiguous and unmatched rows are reported (never
 * guessed), and confirmed part classifications are never changed.
 * GET /api/part-specs/lookup — rows on a retired revision say which revision
 * of their form is active.
 */

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');

const { db } = require('./helpers/testEnv');
const { errorHandler } = require('../middleware/error');
const partSpecsRoutes = require('../routes/part-specs');

const ADMIN = { id: 'u-imp-admin', name: 'Ines Import', role: 'admin' };
const INSPECTOR = { id: 'u-imp-insp', name: 'Iggy Inspector', role: 'inspector' };

async function withServer(user, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; next(); });
  app.use('/api/part-specs', partSpecsRoutes);
  app.use(errorHandler);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try { return await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

async function workbook(rows, header = ['Part Number', 'Description', 'Product Type']) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Parts');
  ws.addRow(header);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function upload(buffer, user = ADMIN, filename = 'parts.xlsx') {
  return withServer(user, async (base) => {
    const form = new FormData();
    form.append('file', new Blob([buffer]), filename);
    const res = await fetch(`${base}/api/part-specs/import`, { method: 'POST', body: form });
    return { status: res.status, body: await res.json() };
  });
}

const tag = crypto.randomUUID().slice(0, 6);
const pn = (label) => `IMP-${tag}-${label}`;
const formOf = (partNumber) => db.all(
  `SELECT t.form_no, t.active FROM part_specs ps JOIN inspection_templates t ON t.id = ps.template_id WHERE ps.part_number = ?`,
  [partNumber]
).map(r => ({ ...r }));
const snapshot = (table) => JSON.stringify(db.all(`SELECT * FROM ${table} ORDER BY id`, []));

test('rows are imported, reported as ambiguous or unmatched, or rejected — each with its reason', async () => {
  const file = await workbook([
    [pn('formno'), 'CAT C15 Cylinder Head', 'PDI-IQI-005'],
    [pn('name'), 'Con rod', 'Connecting Rod'],
    [pn('syn'), 'Head', 'Cyl Head'],
    [pn('inj'), 'Injector', 'INJ'],
    [pn('bearing'), 'Bearing', 'Bearing'],
    [pn('injcam'), 'PDI Cummins Injector Cam', 'Injector Cam'],
    [pn('rod'), 'Rod', 'Rod'],
    [pn('gasket'), 'Injector Gasket', 'Gasket'],
    [pn('retired'), 'Head', 'PDI-IQI-006'],
    [pn('blank'), 'Something', ''],
    ['', 'A description with no part number', 'Piston'],
    ['', '', ''],
  ]);
  const { status, body } = await upload(file);
  assert.strictEqual(status, 200);

  assert.strictEqual(body.imported, 4);
  assert.strictEqual(body.created, 4);
  assert.deepStrictEqual(formOf(pn('formno')), [{ form_no: 'PDI-IQI-005', active: 1 }], 'the active Rev B, never the retired Rev A');
  assert.deepStrictEqual(formOf(pn('name')), [{ form_no: 'PDI-IQI-029', active: 1 }], 'Connecting Rod, not Connecting Rod Bearing');
  assert.deepStrictEqual(formOf(pn('syn')), [{ form_no: 'PDI-IQI-005', active: 1 }]);
  assert.deepStrictEqual(formOf(pn('inj')), [{ form_no: 'PDI-IQI-012', active: 1 }]);

  const rows = (list) => body[list].map(e => e.part_number);
  assert.deepStrictEqual(rows('ambiguous'), [pn('bearing'), pn('injcam'), pn('rod')]);
  assert.deepStrictEqual(rows('unmatched'), [pn('gasket'), pn('retired'), pn('blank')]);
  assert.deepStrictEqual(rows('rejected'), ['']);
  assert.deepStrictEqual(body.counts, { ambiguous: 3, unmatched: 3, rejected: 1, warnings: 0 });

  const byPn = (list, p) => body[list].find(e => e.part_number === p);
  assert.deepStrictEqual(byPn('ambiguous', pn('bearing')).candidates.map(c => c.form_no), ['PDI-IQI-020', 'PDI-IQI-027', 'PDI-IQI-028']);
  assert.match(byPn('unmatched', pn('retired')).reason, /not active/);
  assert.match(byPn('unmatched', pn('blank')).reason, /blank/);
  assert.match(byPn('unmatched', pn('gasket')).reason, /no dedicated inspection form/);
  assert.match(body.rejected[0].reason, /Part Number is blank/);
  assert.strictEqual(body.rejected[0].row, 12);

  for (const p of [pn('bearing'), pn('injcam'), pn('rod'), pn('gasket'), pn('retired'), pn('blank')]) {
    assert.deepStrictEqual(formOf(p), [], `${p} was not imported under a guessed form`);
  }
  // The earlier response shape is kept.
  assert.strictEqual(body.skipped, 7);
  assert.strictEqual(body.errors.length, 7);
});

test('an import never changes confirmed classifications, and reports rows that differ from one', async () => {
  const partNumber = pn('confirmed');
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO part_classifications (id, part_number, part_number_key, form_no, component_type, confirmed_at, updated_at)
     VALUES (?, ?, ?, 'PDI-IQI-007', 'camshaft', ?, ?)`,
    [crypto.randomUUID(), partNumber, partNumber.toUpperCase(), now, now]
  );
  const before = snapshot('part_classifications');
  const beforeHistory = snapshot('part_classification_history');

  const { body } = await upload(await workbook([
    [partNumber.toLowerCase(), 'Injector camshaft', 'Fuel Injector'],
    [pn('agree'), 'Camshaft', 'Camshaft'],
  ]));
  assert.strictEqual(body.imported, 2);
  assert.strictEqual(snapshot('part_classifications'), before, 'confirmed classifications untouched');
  assert.strictEqual(snapshot('part_classification_history'), beforeHistory);
  assert.strictEqual(body.warnings.length, 1);
  assert.match(body.warnings[0].reason, /confirmed inspection type is PDI-IQI-007 \(Camshaft\)\. The confirmed type is kept/);
});

test('a part number listed under two forms in one file is reported', async () => {
  const partNumber = pn('twice');
  const { body } = await upload(await workbook([
    [partNumber, 'Injector camshaft', 'Camshaft'],
    [partNumber, 'Injector camshaft', 'Fuel Injector'],
  ]));
  assert.strictEqual(body.imported, 2);
  assert.strictEqual(body.warnings.length, 1);
  assert.match(body.warnings[0].reason, /Row 2 lists this part number under PDI-IQI-007; this row lists it under PDI-IQI-012/);
});

test('re-importing a part updates its description and keeps its dimensional specs', async () => {
  const partNumber = pn('specs');
  await upload(await workbook([[partNumber, 'Old description', 'Camshaft']]));
  const row = db.get('SELECT id FROM part_specs WHERE part_number = ?', [partNumber]);
  const spec = JSON.stringify({ 'dimensional.1': { type: 'limits', min: '1.000', max: '1.010', unit: 'in' } });
  db.run('UPDATE part_specs SET spec_data = ? WHERE id = ?', [spec, row.id]);

  const { body } = await upload(await workbook([[partNumber, 'New description', 'PDI-IQI-007']]));
  assert.strictEqual(body.updated, 1);
  const after = db.get('SELECT description, spec_data FROM part_specs WHERE id = ?', [row.id]);
  assert.strictEqual(after.description, 'New description');
  assert.strictEqual(after.spec_data, spec, 'specs are not touched by an import');
});

test('rich text and formula cells are read as displayed text', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Parts');
  ws.addRow(['Part Number', 'Description', 'Product Type']);
  ws.addRow([pn('rich'), 'Head', { richText: [{ text: 'Cylinder ' }, { text: 'Head' }] }]);
  const { body } = await upload(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.strictEqual(body.imported, 1);
  assert.deepStrictEqual(formOf(pn('rich')), [{ form_no: 'PDI-IQI-005', active: 1 }]);
});

test('CSV files are imported with the same rules', async () => {
  const csv = `Part Number,Description,Product Type\n${pn('csv1')},Turbo,Turbo\n${pn('csv2')},Spacer,Spacer\n`;
  const { body } = await upload(Buffer.from(csv), ADMIN, 'parts.csv');
  assert.strictEqual(body.imported, 1);
  assert.deepStrictEqual(formOf(pn('csv1')), [{ form_no: 'PDI-IQI-011', active: 1 }]);
  assert.strictEqual(body.ambiguous[0].part_number, pn('csv2'));
});

test('only administrators and QC managers can import', async () => {
  const { status } = await upload(await workbook([[pn('denied'), 'Turbo', 'Turbo']]), INSPECTOR);
  assert.strictEqual(status, 403);
  assert.deepStrictEqual(formOf(pn('denied')), []);
});

test('lookup says which revision of a row’s form is active', async () => {
  const revA = db.get("SELECT id FROM inspection_templates WHERE form_no = 'PDI-IQI-005' AND active = 0 LIMIT 1", []);
  const revB = db.get("SELECT id FROM inspection_templates WHERE form_no = 'PDI-IQI-005' AND active = 1 LIMIT 1", []);
  const partNumber = pn('lookup');
  db.run(`INSERT INTO part_specs (id, template_id, part_number, description, spec_data) VALUES (?, ?, ?, 'Head', '{}')`,
    [crypto.randomUUID(), revA.id, partNumber]);
  const results = await withServer(ADMIN, async (base) => {
    const res = await fetch(`${base}/api/part-specs/lookup?q=${encodeURIComponent(partNumber)}`);
    return (await res.json()).results;
  });
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].template_id, revA.id, 'the row itself is unchanged');
  assert.strictEqual(results[0].template_active, false);
  assert.strictEqual(results[0].active_template_id, revB.id);
});
