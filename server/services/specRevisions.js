'use strict';
/**
 * Part-specific dimensional specifications across revisions of a form.
 *
 * part_specs rows belong to one template revision (template_id). When a form
 * is revised the new revision is a new template, so the specs saved against
 * the earlier revision do not apply to it on their own. This module works out,
 * point by point, which of those specs can serve the new revision unchanged,
 * and copies only those.
 *
 * A saved spec is carried forward only when the new revision has the same
 * inspection point (same key, same kind of section, same measurement name)
 * with the same location and the same requirement written on the form. Any
 * difference means the requirement may have been revised, so the spec is
 * listed for administrative review instead of being copied. A point the new
 * revision no longer has is reported, never mapped to another point. A spec
 * the new revision already has is never replaced.
 *
 * Copies are new rows (or new points on the new revision's row). The earlier
 * revision's rows are never changed, so inspections recorded on it are
 * evaluated exactly as before.
 *
 * Review items clear themselves: once the new revision has its own spec for
 * a point under review, the point is reported as resolved.
 */

const { v4: uuidv4 } = require('uuid');
const { partNumberKey } = require('./partClassification');

const normText = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function parseJson(text, fallback) {
  if (text && typeof text === 'object') return text;
  try { return JSON.parse(text || ''); } catch (_) { return fallback; }
}

const revisionOrder = (a, b) =>
  (Number(b.version) || 1) - (Number(a.version) || 1)
  || String(b.created_at || '').localeCompare(String(a.created_at || ''))
  || String(a.id).localeCompare(String(b.id));

/** Earlier revisions of a template's form, newest first. */
function earlierRevisions(templates, current) {
  const newer = (t) => revisionOrder(t, current) < 0; // t sorts before current: newer
  return (templates || [])
    .filter(t => t.id !== current.id && t.form_no === current.form_no && !newer(t))
    .sort(revisionOrder);
}

/**
 * Compare one part's specs on an earlier revision with the current revision.
 *
 * Returns { apply, unchanged, kept, review, resolved, removed }, each a list of
 * { key, label, section_title, value_text, ... }:
 *   apply      compatible points the current revision has no spec for (copied)
 *   unchanged  compatible points already specified the same
 *   kept       compatible points the current revision specifies differently —
 *              its own value is kept
 *   review     points whose definition or requirement changed, and that the
 *              current revision has no spec for yet
 *   resolved   points that were under review and now have their own spec
 *   removed    points the current revision no longer has
 */
function planCarryForward(rules, { sourceSections, sourceSpecData, targetSections, targetSpecData }) {
  const sourcePoints = rules.listDimensionalPoints(sourceSections).points
    .filter(p => !rules.isSpecEmpty(sourceSpecData?.[p.key]));
  const targetPoints = new Map(rules.listDimensionalPoints(targetSections).points.map(p => [p.key, p]));
  const existing = targetSpecData && typeof targetSpecData === 'object' ? targetSpecData : {};
  const plan = { apply: [], unchanged: [], kept: [], review: [], resolved: [], removed: [] };

  for (const point of sourcePoints) {
    const value = sourceSpecData[point.key];
    const entry = {
      key: point.key,
      label: point.label,
      section_title: point.sectionTitle,
      value_text: rules.specDisplayText(value),
    };
    const target = targetPoints.get(point.key);
    if (!target) {
      plan.removed.push({ ...entry, reason: 'not_on_form', detail: 'This inspection point is not on the current revision of the form.' });
      continue;
    }
    let change = null;
    if (target.sectionType !== point.sectionType || normText(target.label) !== normText(point.label)) {
      change = { reason: 'point_changed', detail: `The current revision defines this point as “${target.label}” (${target.sectionType}).` };
    } else if (normText(target.location) !== normText(point.location)) {
      change = { reason: 'location_changed', detail: `The location changed from “${point.location || '—'}” to “${target.location || '—'}”.` };
    } else if (normText(target.defaultSpec) !== normText(point.defaultSpec)) {
      change = { reason: 'requirement_changed', detail: `The form’s requirement changed from “${point.defaultSpec || '—'}” to “${target.defaultSpec || '—'}”.` };
    }
    const current = existing[point.key];
    const hasOwn = !rules.isSpecEmpty(current);
    if (change) {
      if (hasOwn) plan.resolved.push({ ...entry, ...change, current_text: rules.specDisplayText(current) });
      else plan.review.push({ ...entry, ...change, target_label: target.label });
      continue;
    }
    if (!hasOwn) plan.apply.push({ ...entry, value });
    else if (rules.specsEqual(current, value)) plan.unchanged.push(entry);
    else plan.kept.push({ ...entry, current_text: rules.specDisplayText(current) });
  }
  return plan;
}

function loadTemplates(db) {
  return db.all('SELECT id, form_no, title, component_type, revision, active, version, created_at, sections FROM inspection_templates', []);
}

/**
 * For one active template: each part number with specs on an earlier revision
 * of its form, and what carrying them forward would do. Changes nothing.
 */
function reviewTemplate(db, rules, templateId, templates = loadTemplates(db)) {
  const current = templates.find(t => t.id === templateId);
  if (!current || Number(current.active) !== 1) return null;
  const earlier = earlierRevisions(templates, current);
  const summary = {
    template_id: current.id,
    form_no: current.form_no,
    revision: current.revision || '',
    title: current.title,
    earlier: earlier.map(t => ({ id: t.id, revision: t.revision || '', active: Number(t.active) === 1 })),
    parts: [],
  };
  if (earlier.length === 0) return summary;

  const rank = new Map(earlier.map((t, i) => [t.id, i]));
  const placeholders = earlier.map(() => '?').join(', ');
  const sourceRows = db.all(
    `SELECT * FROM part_specs WHERE template_id IN (${placeholders})`,
    earlier.map(t => t.id)
  );
  // Per part number: its row on the newest earlier revision that has specs.
  const sources = new Map();
  for (const row of sourceRows) {
    const specData = parseJson(row.spec_data, {});
    if (!Object.values(specData).some(v => !rules.isSpecEmpty(v))) continue;
    const key = partNumberKey(row.part_number);
    const prev = sources.get(key);
    if (!prev || rank.get(row.template_id) < rank.get(prev.template_id)) sources.set(key, { ...row, spec_data: specData });
  }
  if (sources.size === 0) return summary;

  const targetRows = db.all('SELECT * FROM part_specs WHERE template_id = ?', [current.id]);
  const targets = new Map();
  for (const row of targetRows) {
    const key = partNumberKey(row.part_number);
    // Prefer the row written exactly as the source's part number.
    if (!targets.has(key) || row.part_number === sources.get(key)?.part_number) targets.set(key, row);
  }

  const sectionsOf = new Map(templates.map(t => [t.id, parseJson(t.sections, {})]));
  for (const [key, source] of [...sources.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const target = targets.get(key) || null;
    const plan = planCarryForward(rules, {
      sourceSections: sectionsOf.get(source.template_id),
      sourceSpecData: source.spec_data,
      targetSections: sectionsOf.get(current.id),
      targetSpecData: target ? parseJson(target.spec_data, {}) : {},
    });
    const sourceTemplate = templates.find(t => t.id === source.template_id);
    summary.parts.push({
      part_number: source.part_number,
      description: source.description || '',
      source: { part_spec_id: source.id, template_id: source.template_id, revision: sourceTemplate?.revision || '' },
      target_part_spec_id: target?.id || null,
      status: plan.review.length ? 'needs_review' : (plan.apply.length ? 'ready' : 'up_to_date'),
      ...plan,
    });
  }
  return summary;
}

/** reviewTemplate for every active template that has earlier revisions. */
function reviewAll(db, rules) {
  const templates = loadTemplates(db);
  const seen = new Set();
  const out = [];
  for (const t of templates.filter(x => Number(x.active) === 1).sort((a, b) => String(a.form_no).localeCompare(String(b.form_no)))) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const r = reviewTemplate(db, rules, t.id, templates);
    if (r && r.parts.length) out.push(r);
  }
  return out;
}

function withSavepoint(db, work) {
  const name = `spec_rev_${uuidv4().replace(/-/g, '')}`;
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

/**
 * Copy the compatible specs onto the current revision. `partNumbers` limits
 * it to those parts (any case); omit it for every part. Points under review,
 * points the revision no longer has and points it already specifies are
 * never written. All parts are written in one transaction.
 *
 * Returns { template_id, results: [{ part_number, applied, created, review }] }.
 */
function carryForward(db, rules, templateId, { partNumbers = null } = {}) {
  const review = reviewTemplate(db, rules, templateId);
  if (!review) return null;
  const wanted = Array.isArray(partNumbers) ? new Set(partNumbers.map(partNumberKey)) : null;
  const now = new Date().toISOString();
  const results = withSavepoint(db, () => review.parts
    .filter(p => !wanted || wanted.has(partNumberKey(p.part_number)))
    .map((p) => {
      const out = { part_number: p.part_number, applied: p.apply.length, created: false, review: p.review.length };
      if (p.apply.length === 0) return out;
      const additions = Object.fromEntries(p.apply.map(e => [e.key, e.value]));
      if (p.target_part_spec_id) {
        const row = db.get('SELECT spec_data FROM part_specs WHERE id = ?', [p.target_part_spec_id]);
        const current = parseJson(row?.spec_data, {});
        // Only points with no spec of their own are added; nothing is replaced.
        const next = { ...current };
        for (const [k, v] of Object.entries(additions)) if (rules.isSpecEmpty(current[k])) next[k] = v;
        db.run('UPDATE part_specs SET spec_data = ?, updated_at = ? WHERE id = ?', [JSON.stringify(next), now, p.target_part_spec_id]);
      } else {
        const source = db.get('SELECT * FROM part_specs WHERE id = ?', [p.source.part_spec_id]);
        db.run(
          `INSERT INTO part_specs (id, template_id, part_number, description, product_family, spec_data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [uuidv4(), templateId, source.part_number, source.description || null, source.product_family || null,
            JSON.stringify(additions), now, now]
        );
        out.created = true;
      }
      return out;
    }));
  return { template_id: templateId, results };
}

module.exports = { earlierRevisions, planCarryForward, reviewTemplate, reviewAll, carryForward };
