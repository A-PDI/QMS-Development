/**
 * New Inspection's part-type helpers (src/lib/partClassification.js): when the
 * confirmation dialog opens, what it offers, and that a late answer cannot
 * set the form for a different part number.
 */

import test from 'node:test'
import assert from 'node:assert'

import {
  MISC_OPTION, MISC_FORM_NO, partNumberKey, classificationKey, selectValueForTemplate, createRequestGate,
  isAutomatic, shouldOpenDialog, dialogOptions, rememberStatement, choiceIsSaved, SOURCE_HINTS,
} from '../src/lib/partClassification.js'

const TEMPLATES = [
  { id: 't12', form_no: 'PDI-IQI-012', title: 'PDI Incoming Quality Inspection — Fuel Injector' },
  { id: 't07', form_no: 'PDI-IQI-007', title: 'PDI Incoming Quality Inspection — Camshaft' },
  { id: 't01', form_no: 'PDI-IQI-001', title: 'PDI Incoming Quality Inspection — Piston' },
  { id: 'tm', form_no: MISC_FORM_NO, title: 'PDI Incoming Quality Inspection — Miscellaneous' },
]
const AMBIGUOUS = {
  status: 'prompt', reason: 'multiple_types', message: 'The description mentions more than one component.',
  candidates: [
    { template_id: 't07', form_no: 'PDI-IQI-007', label: 'Camshaft', sources: ['description'], matched_words: ['Cam'] },
    { template_id: 't12', form_no: 'PDI-IQI-012', label: 'Fuel Injector', sources: ['description', 'catalogue'], matched_words: ['INJ'] },
  ],
  suggest_misc: false,
}

test('the input key ignores case and spacing the way the server does', () => {
  assert.strictEqual(partNumberKey('  ab-12 '), 'AB-12')
  assert.strictEqual(classificationKey(' ab-12', 'Injector   cam '), classificationKey('AB-12 ', 'INJECTOR CAM'))
  assert.notStrictEqual(classificationKey('AB-12', 'Injector'), classificationKey('AB-12', 'Injector Cam'))
  assert.strictEqual(classificationKey('   ', 'Injector'), '', 'no part number, nothing to classify')
})

test('a late response is never applied once a newer request has started', () => {
  const gate = createRequestGate()
  const first = gate.next()
  assert.strictEqual(first(), true)
  const second = gate.next()
  assert.strictEqual(first(), false, 'the earlier part number’s answer is stale')
  assert.strictEqual(second(), true)
  gate.invalidate() // the part number was edited
  assert.strictEqual(second(), false)
})

test('Miscellaneous maps to the builder option; other forms to their template', () => {
  assert.strictEqual(selectValueForTemplate({ id: 'tm', form_no: 'pdi-iqi-misc' }), MISC_OPTION)
  assert.strictEqual(selectValueForTemplate({ id: 't07', form_no: 'PDI-IQI-007' }), 't07')
  assert.strictEqual(selectValueForTemplate(null), '')
})

test('only confirmed and unambiguous results set the Part Type', () => {
  assert.strictEqual(isAutomatic({ status: 'confirmed' }), true)
  assert.strictEqual(isAutomatic({ status: 'matched' }), true)
  assert.strictEqual(isAutomatic(AMBIGUOUS), false)
  assert.strictEqual(isAutomatic(null), false)
  for (const s of ['confirmed', 'catalogue', 'catalogue_and_description', 'description', 'once']) assert.ok(SOURCE_HINTS[s], s)
})

test('the dialog opens once per input and not for a part with no description yet', () => {
  const key = classificationKey('AB-12', 'Injector Cam')
  const dismissed = new Set()
  assert.strictEqual(shouldOpenDialog(AMBIGUOUS, key, dismissed), true)
  dismissed.add(key)
  assert.strictEqual(shouldOpenDialog(AMBIGUOUS, key, dismissed), false, 'not reopened after Cancel')
  assert.strictEqual(shouldOpenDialog(AMBIGUOUS, classificationKey('AB-12', 'Injector Gasket'), dismissed), true, 'a changed description asks again')

  const noMatch = { status: 'prompt', reason: 'no_match', candidates: [], catalogue: [] }
  assert.strictEqual(shouldOpenDialog(noMatch, classificationKey('NEW-1', ''), new Set(), { descriptionEntered: false }), false,
    'waits for the description')
  assert.strictEqual(shouldOpenDialog(noMatch, classificationKey('NEW-1', 'Bracket'), new Set(), { descriptionEntered: true }), true)
  assert.strictEqual(shouldOpenDialog({ status: 'matched' }, key, new Set()), false)
})

test('the dialog suggests the candidates, then every other form, with Miscellaneous last', () => {
  const { suggested, others } = dialogOptions(AMBIGUOUS, TEMPLATES)
  assert.deepStrictEqual(suggested.map(o => o.form_no), ['PDI-IQI-007', 'PDI-IQI-012'])
  assert.deepStrictEqual(suggested[1].badges, ['Description', 'Part catalogue'])
  assert.deepStrictEqual(suggested[0].matched_words, ['Cam'])
  assert.deepStrictEqual(others.map(o => o.form_no), ['PDI-IQI-001', MISC_FORM_NO], 'suggested forms are not repeated')
  assert.strictEqual(others.at(-1).value, MISC_OPTION)
  assert.strictEqual(others[0].label, 'Piston')
})

test('an unsupported component suggests Miscellaneous', () => {
  const r = { status: 'prompt', reason: 'unsupported_component', candidates: [], suggest_misc: true }
  const { suggested, others } = dialogOptions(r, TEMPLATES)
  assert.deepStrictEqual(suggested.map(o => o.value), [MISC_OPTION])
  assert.deepStrictEqual(suggested[0].badges, ['No dedicated form'])
  assert.ok(!others.some(o => o.value === MISC_OPTION), 'not offered twice')
  assert.deepStrictEqual(others.map(o => o.form_no), ['PDI-IQI-001', 'PDI-IQI-007', 'PDI-IQI-012'])
})

test('with nothing recognised, every active form is offered and nothing is suggested', () => {
  const { suggested, others } = dialogOptions({ status: 'prompt', reason: 'no_match', candidates: [] }, TEMPLATES)
  assert.deepStrictEqual(suggested, [])
  assert.strictEqual(others.length, 4)
})

test('the user is told whether the choice is remembered', () => {
  assert.match(rememberStatement(AMBIGUOUS, 'AB-12'), /remembered for future inspections of part AB-12/)
  assert.strictEqual(choiceIsSaved(AMBIGUOUS), true)
  const retired = { status: 'prompt', reason: 'saved_form_inactive', can_correct: false }
  assert.match(rememberStatement(retired, 'AB-12'), /this inspection only/)
  assert.strictEqual(choiceIsSaved(retired), false)
  const retiredAdmin = { ...retired, can_correct: true }
  assert.match(rememberStatement(retiredAdmin, 'AB-12'), /replace the saved inspection type/)
  assert.strictEqual(choiceIsSaved(retiredAdmin), true)
})
