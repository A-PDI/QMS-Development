// Client-side helpers for choosing a part's inspection form on New Inspection.
//
// The server decides (GET /api/part-classifications/resolve); these helpers
// keep the page honest about WHEN it asks and WHAT it shows:
//  - a result is only ever applied to the input it was requested for
//  - a dialog the user cancelled is not reopened for the same input
//  - the dialog never preselects a suggestion
// No React here, so the rules are unit-tested (client/test/partClassification.test.js).

/** Form number of the hidden base template used by one-off Miscellaneous inspections. */
export const MISC_FORM_NO = 'PDI-IQI-MISC'

/** Part Type select value for a Miscellaneous inspection (see NewInspection.jsx). */
export const MISC_OPTION = '__misc'

/** A part number as the server compares it: trimmed, upper case. */
export function partNumberKey(partNumber) {
  return String(partNumber ?? '').trim().toUpperCase()
}

/**
 * The input a classification answers: part number and description, compared
 * the way the server does. '' when there is no part number.
 */
export function classificationKey(partNumber, description) {
  const pn = partNumberKey(partNumber)
  if (!pn) return ''
  const desc = String(description ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
  return `${pn}\u0000${desc}`
}

/** The Part Type select value for a template ('' for none, MISC_OPTION for Miscellaneous). */
export function selectValueForTemplate(template) {
  if (!template) return ''
  return String(template.form_no || '').toUpperCase() === MISC_FORM_NO ? MISC_OPTION : template.id
}

/**
 * A guard so a late response cannot overwrite a newer one. Call next() when
 * a request starts; the function it returns stays true only until another
 * request starts or invalidate() is called.
 */
export function createRequestGate() {
  let current = 0
  return {
    next() {
      current += 1
      const mine = current
      return () => mine === current
    },
    invalidate() { current += 1 },
  }
}

/** Results that set the Part Type without asking. */
export function isAutomatic(result) {
  return result?.status === 'confirmed' || result?.status === 'matched'
}

/**
 * Should the confirmation dialog open on its own for this result?
 * Not when the user already cancelled it for the same input, and not for a
 * new part whose description has not been entered yet (that waits until the
 * description is entered or the inspection is started).
 */
export function shouldOpenDialog(result, key, dismissed, { descriptionEntered = true } = {}) {
  if (result?.status !== 'prompt' || !key) return false
  if (dismissed && dismissed.has(key)) return false
  if (result.reason === 'no_match' && !descriptionEntered && !(result.catalogue || []).length) return false
  return true
}

/** The words shown next to the Part Type label for where its value came from. */
export const SOURCE_HINTS = {
  confirmed: 'saved for this part number',
  catalogue: 'from part catalogue',
  catalogue_and_description: 'from part catalogue',
  description: 'matched from description',
  once: 'this inspection only',
}

const SOURCE_LABELS = {
  catalogue: 'Part catalogue',
  description: 'Description',
  related: 'Related part',
  unsupported: 'No dedicated form',
}

const miscOption = () => ({
  value: MISC_OPTION,
  form_no: MISC_FORM_NO,
  label: 'Miscellaneous — one-off inspection',
  sources: [],
  badges: [],
  matched_words: [],
})

/**
 * The dialog's choices: the suggested forms (with why each is suggested) and
 * every other active form, Miscellaneous last. Suggestions are in form number
 * order; nothing is selected.
 *
 *   templates — the active templates (GET /api/templates)
 */
export function dialogOptions(result, templates = []) {
  const suggested = (result?.candidates || []).map(c => ({
    value: selectValueForTemplate({ id: c.template_id, form_no: c.form_no }),
    form_no: c.form_no,
    label: c.label || c.title || c.form_no,
    sources: c.sources || [],
    badges: (c.sources || []).map(s => SOURCE_LABELS[s] || s),
    matched_words: c.matched_words || [],
  }))
  if (result?.suggest_misc && !suggested.some(s => s.form_no === MISC_FORM_NO)) {
    suggested.push({ ...miscOption(), sources: ['unsupported'], badges: [SOURCE_LABELS.unsupported] })
  }
  const taken = new Set(suggested.map(s => s.form_no))
  const others = (templates || [])
    .filter(t => String(t.form_no || '').toUpperCase() !== MISC_FORM_NO && !taken.has(t.form_no))
    .sort((a, b) => String(a.form_no).localeCompare(String(b.form_no)))
    .map(t => ({
      value: t.id,
      form_no: t.form_no,
      label: String(t.title || '').split(/\s+[—–]\s+/).pop() || t.form_no,
      sources: [],
      badges: [],
      matched_words: [],
    }))
  if (!taken.has(MISC_FORM_NO)) others.push(miscOption())
  return { suggested, others }
}

/**
 * The sentence telling the user what happens to their choice.
 * A saved type whose form was retired can only be replaced by an
 * administrator or QC manager; anyone else's choice is for this inspection only.
 */
export function rememberStatement(result, partNumber) {
  const pn = String(partNumber ?? '').trim()
  if (result?.reason === 'saved_form_inactive') {
    return result.can_correct
      ? `Your selection will replace the saved inspection type and be remembered for future inspections of part ${pn}.`
      : 'Your selection will be used for this inspection only. A QC manager or administrator needs to update the saved inspection type for this part number.'
  }
  return `Your selection will be remembered for future inspections of part ${pn}, for all users.`
}

/** True when a choice in the dialog is saved against the part number. */
export function choiceIsSaved(result) {
  if (result?.reason === 'saved_form_inactive') return !!result.can_correct
  return true
}
