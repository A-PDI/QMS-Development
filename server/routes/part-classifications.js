'use strict';
/**
 * Confirmed inspection types for part numbers.
 *
 *   GET    /resolve?part_number=&description=  which form a part needs
 *   POST   /                                   confirm a part's type (first time)
 *   GET    /                                   list confirmed types       (admin, qc_manager)
 *   PATCH  /:id    { form_no, reason }         correct a confirmed type   (admin, qc_manager)
 *   DELETE /:id    { reason }                  remove; back to matching   (admin, qc_manager)
 *   GET    /history?part_number=               every change for a part    (admin, qc_manager)
 *
 * Resolution order: a confirmed classification is used as it is, without
 * reading the description again. Otherwise the description and the part
 * catalogue are evaluated together (services/partClassification.js).
 *
 * A confirmation is only ever written by a person through POST, and once
 * written it can only be changed by an administrator or QC manager through
 * PATCH/DELETE. Inspections keep the form they were created with — nothing
 * here touches the inspections table.
 */

const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const db = require('../db/adapter');
const { AppError } = require('../middleware/error');
const {
  classify, partNumberKey, activeTemplateForForm, publicTemplate, formLabel, MISC_FORM_NO,
} = require('../services/partClassification');

const ADMIN_ROLES = ['admin', 'qc_manager'];
const PART_NUMBER_MAX = 120;
const DESCRIPTION_MAX = 500;
const REASON_MAX = 500;

const isAdmin = (user) => ADMIN_ROLES.includes(user?.role);

/**
 * May this user start inspections? Mirrors the New Inspection page: admins
 * and QC managers always; others unless their page permissions leave out
 * New Inspection.
 */
function canCreateInspections(user) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  let perms = user.permissions;
  if (!perms) return true;
  try { if (typeof perms === 'string') perms = JSON.parse(perms); } catch (_) { return true; }
  if (!Array.isArray(perms?.tabs)) return true;
  return perms.tabs.includes('new_inspection');
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req.user)) return next(new AppError('Only an administrator or QC manager can change a saved inspection type.', 403, 'FORBIDDEN'));
  next();
}

function loadTemplates() {
  return db.all('SELECT id, form_no, title, component_type, revision, active, version, created_at FROM inspection_templates', []);
}

function cleanText(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function serialize(row, templates) {
  if (!row) return null;
  const current = activeTemplateForForm(templates, row.form_no);
  const anyRevision = templates.find(t => t.form_no === row.form_no);
  return {
    id: row.id,
    part_number: row.part_number,
    form_no: row.form_no,
    form_label: current ? formLabel(current) : (anyRevision ? formLabel(anyRevision) : row.form_no),
    form_active: !!current,
    template: publicTemplate(current),
    component_type: row.component_type,
    description: row.description || '',
    source: row.source,
    confirmed_by_name: row.confirmed_by_name || '',
    confirmed_at: row.confirmed_at,
    updated_by_name: row.updated_by_name || '',
    updated_at: row.updated_at,
  };
}

function findByKey(key) {
  return db.get('SELECT * FROM part_classifications WHERE part_number_key = ?', [key]);
}

function addHistory({ classification, action, oldFormNo = null, newFormNo = null, reason = null, user, now }) {
  db.run(
    `INSERT INTO part_classification_history
       (id, classification_id, part_number, part_number_key, action, old_form_no, new_form_no, description, reason, actor_id, actor_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uuidv4(), classification.id, classification.part_number, classification.part_number_key, action,
      oldFormNo, newFormNo, classification.description || null, reason, user?.id || null, user?.name || null, now]
  );
}

function withSavepoint(work) {
  const name = `part_class_${uuidv4().replace(/-/g, '')}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = work();
    db.exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      db.exec(`RELEASE SAVEPOINT ${name}`);
    } catch (_) { /* the original error wins */ }
    throw err;
  }
}

/** The active form a request names, or a 400. */
function requireActiveForm(templates, formNo) {
  const wanted = cleanText(formNo, 60);
  if (!wanted) throw new AppError('Choose an inspection type', 400, 'VALIDATION_ERROR');
  const t = activeTemplateForForm(templates, wanted);
  if (!t) throw new AppError(`Inspection form ${wanted} is not an active form`, 400, 'FORM_NOT_ACTIVE');
  return t;
}

// GET /api/part-classifications/resolve?part_number=&description=
router.get('/resolve', (req, res, next) => {
  try {
    const partNumber = cleanText(req.query.part_number, PART_NUMBER_MAX);
    if (!partNumber) return next(new AppError('part_number is required', 400, 'VALIDATION_ERROR'));
    const key = partNumberKey(partNumber);
    const templates = loadTemplates();
    const byId = new Map(templates.map(t => [t.id, t]));
    const misc = activeTemplateForForm(templates, MISC_FORM_NO);

    // The part's catalogue rows, each on the active revision of its form.
    const rows = db.all(
      'SELECT id, template_id, part_number, description FROM part_specs WHERE UPPER(TRIM(part_number)) = ?',
      [key]
    );
    const catalogue = [];
    const catalogueTemplates = [];
    for (const row of rows) {
      const t = byId.get(row.template_id);
      const current = t ? activeTemplateForForm(templates, t.form_no) : null;
      catalogue.push({
        form_no: t?.form_no || null,
        label: t ? formLabel(t) : '',
        active: !!current,
        description: row.description || '',
      });
      if (current) catalogueTemplates.push(current);
    }

    const given = cleanText(req.query.description, DESCRIPTION_MAX);
    const description = given || [...new Set(rows.map(r => String(r.description || '').trim()).filter(Boolean))];
    const base = {
      part_number: partNumber,
      catalogue,
      misc_template_id: misc?.id || null,
      can_correct: isAdmin(req.user),
      can_confirm: canCreateInspections(req.user),
    };

    const saved = findByKey(key);
    if (saved) {
      const classification = serialize(saved, templates);
      if (classification.form_active) {
        return res.json({
          ...base,
          status: 'confirmed', reason: 'confirmed', source: 'confirmed',
          template: classification.template, candidates: [], suggest_misc: false, mentions: [],
          message: '', classification,
        });
      }
      // The saved form has been retired: the user must choose what to use.
      const r = classify({ description, templates, catalogueTemplates });
      return res.json({
        ...base,
        ...r,
        status: 'prompt', reason: 'saved_form_inactive', source: null, template: null,
        message: `This part number was saved as ${classification.form_no} (${classification.form_label}), which no longer has an active inspection form.`,
        classification,
      });
    }

    const r = classify({ description, templates, catalogueTemplates });
    res.json({ ...base, ...r, classification: null });
  } catch (err) { next(err); }
});

// POST /api/part-classifications   { part_number, form_no, description }
// Saves the inspection type a person confirmed. Never replaces an existing
// confirmation: a second confirmation gets 409 with the saved one.
router.post('/', (req, res, next) => {
  try {
    if (!canCreateInspections(req.user)) {
      return next(new AppError('You do not have permission to start inspections', 403, 'FORBIDDEN'));
    }
    const partNumber = cleanText(req.body?.part_number, PART_NUMBER_MAX);
    if (!partNumber) return next(new AppError('part_number is required', 400, 'VALIDATION_ERROR'));
    const key = partNumberKey(partNumber);
    const templates = loadTemplates();
    const template = requireActiveForm(templates, req.body?.form_no);

    const existing = findByKey(key);
    if (existing) {
      return res.status(409).json({
        error: `Part ${existing.part_number} is already saved as ${existing.form_no}`,
        code: 'ALREADY_CLASSIFIED',
        classification: serialize(existing, templates),
      });
    }

    const now = new Date().toISOString();
    const row = {
      id: uuidv4(),
      part_number: partNumber,
      part_number_key: key,
      form_no: template.form_no,
      component_type: template.component_type,
      description: cleanText(req.body?.description, DESCRIPTION_MAX) || null,
    };
    try {
      withSavepoint(() => {
        db.run(
          `INSERT INTO part_classifications
             (id, part_number, part_number_key, form_no, component_type, description, source,
              confirmed_by, confirmed_by_name, confirmed_at, updated_by, updated_by_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'user_confirmed', ?, ?, ?, ?, ?, ?)`,
          [row.id, row.part_number, row.part_number_key, row.form_no, row.component_type, row.description,
            req.user?.id || null, req.user?.name || null, now, req.user?.id || null, req.user?.name || null, now]
        );
        addHistory({ classification: row, action: 'confirmed', newFormNo: row.form_no, user: req.user, now });
      });
    } catch (err) {
      // Someone else confirmed the same part number a moment earlier.
      if (/UNIQUE constraint/i.test(err?.message || '')) {
        const winner = findByKey(key);
        return res.status(409).json({
          error: `Part ${winner?.part_number || partNumber} is already saved as ${winner?.form_no || 'another type'}`,
          code: 'ALREADY_CLASSIFIED',
          classification: serialize(winner, templates),
        });
      }
      throw err;
    }
    res.status(201).json({ classification: serialize(findByKey(key), templates) });
  } catch (err) { next(err); }
});

// GET /api/part-classifications/history?part_number=
// Every confirmation, correction and removal for a part number, newest first.
router.get('/history', requireAdmin, (req, res, next) => {
  try {
    const key = partNumberKey(cleanText(req.query.part_number, PART_NUMBER_MAX));
    if (!key) return next(new AppError('part_number is required', 400, 'VALIDATION_ERROR'));
    const history = db.all(
      `SELECT id, part_number, action, old_form_no, new_form_no, description, reason, actor_name, created_at
       FROM part_classification_history WHERE part_number_key = ? ORDER BY created_at DESC, id DESC`,
      [key]
    );
    res.json({ history });
  } catch (err) { next(err); }
});

// GET /api/part-classifications?search=
router.get('/', requireAdmin, (req, res, next) => {
  try {
    const search = cleanText(req.query.search, 120);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 2000);
    let sql = 'SELECT * FROM part_classifications';
    const params = [];
    if (search) {
      sql += ' WHERE part_number LIKE ? OR description LIKE ? OR form_no LIKE ?';
      const like = `%${search}%`;
      params.push(like, like, like);
    }
    sql += ' ORDER BY part_number_key ASC LIMIT ?';
    params.push(limit);
    const templates = loadTemplates();
    const total = db.get('SELECT COUNT(*) AS n FROM part_classifications', []).n;
    res.json({ classifications: db.all(sql, params).map(r => serialize(r, templates)), total });
  } catch (err) { next(err); }
});

function requireReason(body) {
  const reason = cleanText(body?.reason, REASON_MAX);
  if (!reason) throw new AppError('Give a reason for the change', 400, 'VALIDATION_ERROR');
  return reason;
}

// PATCH /api/part-classifications/:id   { form_no, reason }
router.patch('/:id', requireAdmin, (req, res, next) => {
  try {
    const existing = db.get('SELECT * FROM part_classifications WHERE id = ?', [req.params.id]);
    if (!existing) return next(new AppError('Saved inspection type not found', 404, 'NOT_FOUND'));
    const templates = loadTemplates();
    const template = requireActiveForm(templates, req.body?.form_no);
    const reason = requireReason(req.body);
    if (template.form_no === existing.form_no) {
      return res.json({ classification: serialize(existing, templates), changed: false });
    }
    const now = new Date().toISOString();
    withSavepoint(() => {
      db.run(
        `UPDATE part_classifications
           SET form_no = ?, component_type = ?, source = 'admin_correction',
               updated_by = ?, updated_by_name = ?, updated_at = ?
         WHERE id = ?`,
        [template.form_no, template.component_type, req.user?.id || null, req.user?.name || null, now, existing.id]
      );
      addHistory({
        classification: existing, action: 'corrected', oldFormNo: existing.form_no, newFormNo: template.form_no,
        reason, user: req.user, now,
      });
    });
    const row = db.get('SELECT * FROM part_classifications WHERE id = ?', [existing.id]);
    res.json({ classification: serialize(row, templates), changed: true });
  } catch (err) { next(err); }
});

// DELETE /api/part-classifications/:id   { reason }
// The part goes back to being matched from its description and catalogue.
router.delete('/:id', requireAdmin, (req, res, next) => {
  try {
    const existing = db.get('SELECT * FROM part_classifications WHERE id = ?', [req.params.id]);
    if (!existing) return next(new AppError('Saved inspection type not found', 404, 'NOT_FOUND'));
    const reason = requireReason(req.body);
    const now = new Date().toISOString();
    withSavepoint(() => {
      db.run('DELETE FROM part_classifications WHERE id = ?', [existing.id]);
      addHistory({ classification: existing, action: 'removed', oldFormNo: existing.form_no, reason, user: req.user, now });
    });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.canCreateInspections = canCreateInspections;
