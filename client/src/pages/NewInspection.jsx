import { useState, useEffect, useRef } from 'react'
import { useNavigate, Navigate } from 'react-router-dom'
import { useTemplates } from '../hooks/useTemplates'
import { useCreateInspection } from '../hooks/useInspections'
import {
  resolvePartClassification, useConfirmPartClassification, useUpdatePartClassification,
} from '../hooks/usePartClassification'
import { useToast } from '../hooks/useToast'
import { getUser } from '../lib/auth'
import { X, Wrench, Loader2, AlertTriangle } from 'lucide-react'
import PartNumberCombobox from '../components/PartNumberCombobox'
import PartTypeDialog from '../components/PartTypeDialog'
import {
  MISC_OPTION, MISC_FORM_NO, classificationKey, partNumberKey, selectValueForTemplate, createRequestGate,
  isAutomatic, shouldOpenDialog, choiceIsSaved, SOURCE_HINTS,
} from '../lib/partClassification'

// Part Number, Part Description and Part Type are rendered first (in that
// order) as a dedicated lookup block. The remaining header fields follow.
// The Lot / Serial No. is NOT here: a serial number is entered per inspected
// item in the inspection form, so the inspection points and images recorded
// against an item belong to that item's serial.
const FIELD_CONFIG = [
  { key: 'po_number',      label: 'PO Number',         required: true,  type: 'text' },
  { key: 'date_received',  label: 'Date Received',      required: true,  type: 'date' },
  { key: 'inspector_name', label: 'Inspector Name',     required: true,  type: 'text' },
]

// How the Part Type is chosen
// ---------------------------
// When a part number is picked from the list, entered in full (Enter, or
// leaving the field), or its description is edited and left, the server
// works out the form (GET /api/part-classifications/resolve):
//   confirmed / matched → the Part Type is set, with a hint saying why
//   prompt              → PartTypeDialog asks; the user's choice is saved
//                         against the part number for everyone
// Nothing is requested while the user is typing. A response is applied only
// if it answers the part number and description still on the form, so a slow
// reply can never set the form for a different part. A dialog the user
// cancelled is not reopened for the same input. A Part Type picked by hand is
// used for this inspection only and is never saved.

export default function NewInspection() {
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { data: templates = [], isLoading } = useTemplates()
  const create = useCreateInspection()
  const confirmType = useConfirmPartClassification()
  const updateType = useUpdatePartClassification()

  const currentUser = getUser()
  // Check if user is allowed to create new inspections
  const isAdminRole = currentUser && (currentUser.role === 'admin' || currentUser.role === 'qc_manager')
  const userPerms = (() => {
    try { return currentUser?.permissions ? JSON.parse(currentUser.permissions) : null } catch { return null }
  })()
  const canCreateNew = isAdminRole || !userPerms || (Array.isArray(userPerms?.tabs) && userPerms.tabs.includes('new_inspection'))
  const [form, setForm] = useState({ inspector_name: currentUser?.name || '', item_count: 1 })
  const [submitting, setSubmitting] = useState(false)
  // Whether the description was filled in from the part catalogue (for the hint).
  const [descriptionFilled, setDescriptionFilled] = useState(false)

  // The Part Type, where it came from (a SOURCE_HINTS key, or 'manual'), and
  // the classification it came from. Refs mirror state for async handlers.
  const [templateId, setTemplateIdState] = useState('')
  const templateIdRef = useRef('')
  const setTemplateId = (v) => { templateIdRef.current = v; setTemplateIdState(v) }
  const [typeSource, setTypeSourceState] = useState(null)
  const typeSourceRef = useRef(null)
  const setTypeSource = (v) => { typeSourceRef.current = v; setTypeSourceState(v) }
  const [classification, setClassificationState] = useState(null)
  const classificationRef = useRef(null)
  const setClassification = (v) => { classificationRef.current = v; setClassificationState(v) }
  const [classifying, setClassifying] = useState(false)
  const [dialogOpen, setDialogOpenState] = useState(false)
  const dialogOpenRef = useRef(false)
  const setDialogOpen = (v) => { dialogOpenRef.current = v; setDialogOpenState(v) }

  const committedKeyRef = useRef('')      // the input the current classification answers
  const committedPnRef = useRef('')       // its part number
  const pendingRef = useRef(Promise.resolve(null))
  const gateRef = useRef(createRequestGate())
  const abortRef = useRef(null)
  const dismissedRef = useRef(new Set())  // inputs whose dialog the user cancelled or answered
  const manualPnRef = useRef(null)        // the part number a Part Type was picked by hand for

  // Close on Escape key — unless the inspection type dialog is open (Escape closes that).
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape' && !dialogOpenRef.current) navigate(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  // Cancel an outstanding request when the page closes.
  useEffect(() => () => abortRef.current?.abort(), [])

  const automaticSource = () => typeSourceRef.current && typeSourceRef.current !== 'manual'

  /** Forget the classification; clear a Part Type that came from it. */
  function clearClassification() {
    gateRef.current.invalidate()
    abortRef.current?.abort()
    abortRef.current = null
    committedKeyRef.current = ''
    committedPnRef.current = ''
    pendingRef.current = Promise.resolve(null)
    setClassification(null)
    setClassifying(false)
    setDialogOpen(false)
    if (automaticSource()) { setTemplateId(''); setTypeSource(null) }
  }

  function applyResult(result, { partNumber, description, trigger }) {
    setClassification(result)
    let effectiveDescription = description
    // A part number entered in full gets its catalogue description, if it has one.
    if (!description.trim()) {
      const descriptions = [...new Set((result.catalogue || []).map(c => String(c.description || '').trim()).filter(Boolean))]
      if (descriptions.length === 1) {
        effectiveDescription = descriptions[0]
        setForm(f => ({ ...f, description: descriptions[0] }))
        setDescriptionFilled(true)
        // This result already answers the filled-in description.
        committedKeyRef.current = classificationKey(partNumber, effectiveDescription)
      }
    }
    const pickedByHand = typeSourceRef.current === 'manual' && manualPnRef.current === partNumberKey(partNumber)
    if (isAutomatic(result)) {
      if (!pickedByHand) {
        setTemplateId(selectValueForTemplate(result.template))
        setTypeSource(result.source)
      }
      return
    }
    if (automaticSource()) { setTemplateId(''); setTypeSource(null) }
    if (pickedByHand) return
    const open = trigger === 'start'
      || shouldOpenDialog(result, committedKeyRef.current, dismissedRef.current, { descriptionEntered: !!effectiveDescription.trim() })
    if (open) setDialogOpen(true)
  }

  /**
   * Classify the part as entered. The same input is never requested twice
   * (the earlier answer is returned), so finishing a field again does not
   * reopen a dialog. Resolves to the result, or null when superseded.
   */
  function classifyPart(partNumber, description, { trigger }) {
    const pn = String(partNumber || '')
    const desc = String(description || '')
    const key = classificationKey(pn, desc)
    if (!key) { clearClassification(); return Promise.resolve(null) }
    if (key === committedKeyRef.current) return pendingRef.current
    if (partNumberKey(pn) !== committedPnRef.current && automaticSource()) {
      // A different part: what was chosen for the previous one no longer applies.
      setTemplateId('')
      setTypeSource(null)
    }
    committedKeyRef.current = key
    committedPnRef.current = partNumberKey(pn)
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const isCurrent = gateRef.current.next()
    setClassifying(true)
    const request = resolvePartClassification(pn.trim(), desc.trim(), { signal: controller.signal })
      .then((result) => {
        if (!isCurrent()) return null
        applyResult(result, { partNumber: pn, description: desc, trigger })
        return result
      })
      .catch((err) => {
        if (!isCurrent() || err?.code === 'ERR_CANCELED') return null
        committedKeyRef.current = '' // let the next attempt ask again
        showToast(err?.response?.data?.error || 'Could not check the inspection type for this part — choose the Part Type below.', 'error')
        return null
      })
      .finally(() => { if (isCurrent()) setClassifying(false) })
    pendingRef.current = request
    return request
  }

  // A known part number chosen from the list: fill the description and classify.
  function handlePartSelect(rec) {
    const description = rec.description || form.description || ''
    setForm(f => ({ ...f, part_number: rec.part_number, description }))
    setDescriptionFilled(!!rec.description)
    classifyPart(rec.part_number, description, { trigger: 'select' })
  }

  // Typing in the part-number box: results for another part number are stale.
  function handlePartNumberChange(val) {
    setForm(f => ({ ...f, part_number: val }))
    if (descriptionFilled) setDescriptionFilled(false)
    if (partNumberKey(val) !== committedPnRef.current) clearClassification()
  }

  // A part number entered in full (Enter, or leaving the field).
  function handlePartNumberCommit(val) {
    classifyPart(val, form.description || '', { trigger: 'commit' })
  }

  function handleDescriptionBlur() {
    if ((form.part_number || '').trim()) classifyPart(form.part_number, form.description || '', { trigger: 'description' })
  }

  function handleTypeChange(value) {
    setTemplateId(value)
    setTypeSource(value ? 'manual' : null)
    manualPnRef.current = partNumberKey(form.part_number)
  }

  function handleDialogCancel() {
    dismissedRef.current.add(committedKeyRef.current)
    setDialogOpen(false)
  }

  async function handleDialogConfirm(option) {
    const result = classificationRef.current
    const partNumber = (form.part_number || '').trim()
    try {
      if (!choiceIsSaved(result)) {
        // A retired saved type that only an administrator can replace.
        setTemplateId(option.value)
        setTypeSource('once')
      } else if (result?.reason === 'saved_form_inactive') {
        const saved = await updateType.mutateAsync({
          id: result.classification.id,
          form_no: option.form_no,
          reason: `The saved form ${result.classification.form_no} is no longer active; replaced from New Inspection.`,
        })
        setClassification({ ...result, status: 'confirmed', source: 'confirmed', classification: saved })
        setTemplateId(option.value)
        setTypeSource('confirmed')
      } else {
        const saved = await confirmType.mutateAsync({ part_number: partNumber, form_no: option.form_no, description: form.description || '' })
        setClassification({ ...result, status: 'confirmed', source: 'confirmed', classification: saved })
        setTemplateId(option.value)
        setTypeSource('confirmed')
      }
      manualPnRef.current = null
      dismissedRef.current.add(committedKeyRef.current)
      setDialogOpen(false)
    } catch (err) {
      const saved = err?.response?.status === 409 ? err.response.data?.classification : null
      if (saved) {
        // Someone saved this part number's type first: use theirs.
        if (saved.template) {
          setTemplateId(selectValueForTemplate(saved.template))
          setTypeSource('confirmed')
        }
        setClassification({ ...result, status: 'confirmed', source: 'confirmed', classification: saved, template: saved.template })
        dismissedRef.current.add(committedKeyRef.current)
        setDialogOpen(false)
        showToast(`Part ${saved.part_number} was already saved as ${saved.form_no} (${saved.form_label})${saved.confirmed_by_name ? ` by ${saved.confirmed_by_name}` : ''}. That type has been loaded.`, 'info')
        return
      }
      showToast(err?.response?.data?.error || 'Could not save the inspection type', 'error')
    }
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (submitting) return
    const hadType = !!templateIdRef.current
    if ((form.part_number || '').trim()) {
      const result = await classifyPart(form.part_number, form.description || '', { trigger: 'start' })
      if (!templateIdRef.current) {
        if ((result || classificationRef.current)?.status === 'prompt') setDialogOpen(true)
        else showToast('Please select a Part Type', 'error')
        return
      }
      if (!hadType) {
        // The Part Type was only just filled in: let the user see it first.
        showToast('The Part Type has been filled in for this part number — check it, then press Start Inspection.', 'info')
        return
      }
    }
    const chosen = templateIdRef.current
    if (!chosen) {
      showToast('Please select a Part Type', 'error')
      return
    }
    // Miscellaneous / one-off inspection: hand off the header details to the
    // builder, where the inspector assembles the sections and items on the fly.
    if (chosen === MISC_OPTION) {
      const itemCount = Math.min(100, Math.max(1, parseInt(form.item_count, 10) || 1))
      navigate('/inspections/new/misc', { state: { form: { ...form, item_count: itemCount } } })
      return
    }
    setSubmitting(true)
    try {
      const itemCount = Math.min(100, Math.max(1, parseInt(form.item_count, 10) || 1))
      const inspection = await create.mutateAsync({ template_id: chosen, ...form, item_count: itemCount })
      navigate(`/inspections/${inspection.id}/edit`)
    } catch (err) {
      showToast(err?.response?.data?.error || err.message || 'Failed to create inspection', 'error')
      setSubmitting(false)
    }
  }

  // What the Part Type field says about where its value came from.
  const typeHint = typeSource && SOURCE_HINTS[typeSource]
  const suggestedValue = isAutomatic(classification) ? selectValueForTemplate(classification.template) : ''
  const overridden = typeSource === 'manual' && suggestedValue && suggestedValue !== templateId
  const needsConfirmation = classification?.status === 'prompt' && !dialogOpen && (!templateId || typeSource === 'manual')
  // Redirect restricted users away before rendering
  if (!canCreateNew) return <Navigate to='/my-inspections' replace />

  return (
    <>
    {/* Full-screen backdrop */}
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50"
      onClick={e => { if (e.target === e.currentTarget) navigate(-1) }}
    >
      <div className="relative bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg sm:mx-4 max-h-[95vh] sm:max-h-[90vh] overflow-y-auto">

        {/* Modal header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-gray-100 sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-gray-900">New Inspection</h2>
            <p className="text-xs text-gray-500 mt-0.5">Enter inspection details to begin</p>
          </div>
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Close"
            className="p-2 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors flex-shrink-0 min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form body */}
        <form onSubmit={handleCreate} className="px-4 sm:px-6 py-4 sm:py-5 space-y-4">

          {/* 1) Part Number — primary field, drives auto-fill */}
          <div>
            <label htmlFor="field-part_number" className="block text-xs font-semibold text-gray-700 mb-1">
              Part Number <span className="text-red-400">*</span>
            </label>
            <PartNumberCombobox
              id="field-part_number"
              required
              uniqueParts
              value={form.part_number || ''}
              onChange={handlePartNumberChange}
              onSelect={handlePartSelect}
              onCommit={handlePartNumberCommit}
            />
          </div>

          {/* 2) Part Description — auto-filled from a known part number */}
          <div>
            <label htmlFor="field-description" className="block text-xs font-semibold text-gray-700 mb-1">
              Part Description
              {descriptionFilled && (
                <span className="ml-1.5 text-[10px] font-medium text-pdi-navy">· auto-filled</span>
              )}
            </label>
            <input
              id="field-description"
              type="text"
              value={form.description || ''}
              onChange={e => { setForm(f => ({ ...f, description: e.target.value })); setDescriptionFilled(false) }}
              onBlur={handleDescriptionBlur}
              className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy min-h-[40px]"
            />
          </div>

          {/* 3) Part Type — from the part number's saved type, its catalogue entry and description */}
          <div>
            <label htmlFor="field-part_type" className="block text-xs font-semibold text-gray-700 mb-1">
              Part Type <span className="text-red-400">*</span>
              {typeHint && (
                <span className="ml-1.5 text-[10px] font-medium text-pdi-navy">· {typeHint}</span>
              )}
            </label>
            {isLoading ? (
              <div className="h-10 bg-gray-100 rounded-lg animate-pulse" />
            ) : (
              <select
                id="field-part_type"
                required
                value={templateId}
                onChange={e => handleTypeChange(e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy bg-white min-h-[40px]"
              >
                <option value="">— Select inspection form —</option>
                {templates
                  .filter(t => t.form_no !== MISC_FORM_NO)
                  .map(t => (
                    <option key={t.id} value={t.id}>
                      {t.form_no} · {t.title.replace('PDI Incoming Quality Inspection — ', '')}
                    </option>
                  ))}
                <option value={MISC_OPTION}>Miscellaneous — one-off inspection</option>
              </select>
            )}
            {classifying && (
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-gray-500" role="status">
                <Loader2 size={12} className="animate-spin" /> Checking the inspection type for this part…
              </p>
            )}
            {!classifying && needsConfirmation && (
              <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-amber-700" role="status">
                <AlertTriangle size={12} className="flex-shrink-0" />
                <span>{templateId ? 'This choice is for this inspection only.' : 'The inspection type for this part needs to be confirmed.'}</span>
                <button type="button" onClick={() => setDialogOpen(true)} className="font-semibold text-pdi-navy hover:underline min-h-[32px]">
                  Choose and remember…
                </button>
              </p>
            )}
            {!classifying && overridden && (
              <p className="mt-1 text-[11px] text-gray-500" role="status">
                {classification.status === 'confirmed' ? 'Saved type' : 'Suggested type'} for this part:{' '}
                <span className="font-medium text-gray-700">{classification.template.form_no} · {classification.template.label}</span>.
                {' '}Your choice is used for this inspection only.
                {classification.status === 'confirmed' && isAdminRole && ' To change the saved type, use Admin → Part Types.'}
              </p>
            )}
            {!classifying && typeSource === 'once' && classification?.classification && (
              <p className="mt-1 text-[11px] text-amber-700" role="status">
                The saved type {classification.classification.form_no} is no longer an active form. A QC manager or administrator needs to update it.
              </p>
            )}
          </div>

          {/* Admin: Build Custom Form link */}
          {isAdminRole && (
            <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-pdi-frost border border-pdi-navy/10">
              <Wrench size={14} className="text-pdi-navy/60 flex-shrink-0" />
              <span className="text-xs text-gray-600 flex-1">Need a form for a new part type?</span>
              <button
                type="button"
                onClick={() => navigate('/inspections/new/custom')}
                className="text-xs font-semibold text-pdi-navy hover:underline flex-shrink-0"
              >
                Build Custom Form →
              </button>
            </div>
          )}

          {/* Number of Items — how many items this inspection covers */}
          <div>
            <label htmlFor="field-item_count" className="block text-xs font-semibold text-gray-700 mb-1">
              Number of Items <span className="text-red-400">*</span>
            </label>
            <input
              id="field-item_count"
              type="number"
              min={1}
              max={100}
              step={1}
              required
              value={form.item_count}
              onChange={e => setForm(f => ({ ...f, item_count: e.target.value }))}
              onBlur={e => {
                const n = Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 1))
                setForm(f => ({ ...f, item_count: n }))
              }}
              className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy min-h-[40px]"
            />
            <p className="mt-1 text-[11px] text-gray-500">A separate inspection form is created for each item, each with its own serial number; the header stays the same.</p>
          </div>

          {/* Remaining header fields — single column on mobile, two columns on sm+ */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {FIELD_CONFIG.map(({ key, label, required, type, wide }) => (
              <div key={key} className={wide ? 'sm:col-span-2' : ''}>
                <label htmlFor={`field-${key}`} className="block text-xs font-semibold text-gray-700 mb-1">
                  {label}
                  {required && <span className="text-red-400 ml-0.5">*</span>}
                </label>
                <input
                  id={`field-${key}`}
                  type={type}
                  required={required}
                  value={form[key] || ''}
                  onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy min-h-[40px]"
                />
              </div>
            ))}
          </div>

          {/* Actions — stack on very narrow screens, row on sm+ */}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="px-4 py-2.5 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 text-sm bg-pdi-navy text-white rounded-lg hover:bg-pdi-navy-light disabled:opacity-50 transition-colors min-h-[44px] font-medium"
            >
              {submitting ? 'Creating…' : 'Start Inspection'}
            </button>
          </div>

        </form>
      </div>
    </div>
    <PartTypeDialog
      open={dialogOpen}
      result={classification}
      partNumber={(form.part_number || '').trim()}
      description={form.description || ''}
      templates={templates}
      saving={confirmType.isPending || updateType.isPending}
      onConfirm={handleDialogConfirm}
      onCancel={handleDialogCancel}
    />
    </>
  )
}