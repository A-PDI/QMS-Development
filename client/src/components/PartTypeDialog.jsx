import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Info, Loader2 } from 'lucide-react'
import { Dialog } from './ui/dialog'
import { dialogOptions, rememberStatement } from '../lib/partClassification'

/**
 * Asks which inspection form a part needs when its description and catalogue
 * entry do not settle it (see GET /api/part-classifications/resolve).
 *
 * Shows the part number and description, why the user is being asked, the
 * suggested inspection types and every other active form. Nothing is
 * preselected; Confirm Selection stays disabled until the user chooses.
 *
 * Props:
 *  - open, result, partNumber, description
 *  - templates: active templates (GET /api/templates)
 *  - saving: true while the choice is being saved
 *  - onConfirm(option): option is { value, form_no, label }
 *  - onCancel()
 */
export default function PartTypeDialog({ open, result, partNumber, description, templates, saving, onConfirm, onCancel }) {
  const { suggested, others } = useMemo(() => dialogOptions(result, templates), [result, templates])
  const [choice, setChoice] = useState('')

  // A new question starts with nothing chosen.
  useEffect(() => { if (open) setChoice('') }, [open, result])

  const all = [...suggested, ...others]
  const selected = all.find(o => o.value === choice) || null
  const otherValue = others.some(o => o.value === choice) ? choice : ''

  function submit(e) {
    e.preventDefault()
    if (selected && !saving) onConfirm(selected)
  }

  return (
    <Dialog open={open} onClose={saving ? undefined : onCancel} title="Confirm inspection type">
      <form onSubmit={submit} className="space-y-4">
        <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5">
          <dt className="text-xs font-semibold text-gray-500 pt-0.5">Part Number</dt>
          <dd className="font-mono font-semibold text-pdi-navy break-all">{partNumber}</dd>
          <dt className="text-xs font-semibold text-gray-500 pt-0.5">Description</dt>
          <dd className="text-gray-800 break-words">{description || <span className="text-gray-400">—</span>}</dd>
        </dl>

        {result?.message && (
          <p className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
            <span>{result.message}</span>
          </p>
        )}

        <fieldset>
          <legend className="text-xs font-semibold text-gray-700 mb-1.5">Suggested inspection types</legend>
          {suggested.length === 0 ? (
            <p className="text-sm text-gray-500">No inspection type could be suggested. Choose one below.</p>
          ) : (
            <div className="space-y-2" role="radiogroup">
              {suggested.map(o => (
                <label
                  key={o.value}
                  className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 cursor-pointer min-h-[44px] transition-colors ${
                    choice === o.value ? 'border-pdi-navy bg-pdi-frost ring-1 ring-pdi-navy' : 'border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="part-type-choice"
                    value={o.value}
                    checked={choice === o.value}
                    onChange={() => setChoice(o.value)}
                    className="mt-1 accent-pdi-navy"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-gray-900">{o.label}</span>
                    <span className="block text-xs text-gray-500">
                      {o.form_no}
                      {o.matched_words.length > 0 && <> · matched “{o.matched_words.join('”, “')}”</>}
                    </span>
                    {o.badges.length > 0 && (
                      <span className="flex flex-wrap gap-1 mt-1">
                        {o.badges.map(b => (
                          <span key={b} className="text-[10px] font-medium text-pdi-navy bg-pdi-navy/10 px-1.5 py-0.5 rounded">{b}</span>
                        ))}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div>
          <label htmlFor="part-type-other" className="block text-xs font-semibold text-gray-700 mb-1">Other inspection type</label>
          <select
            id="part-type-other"
            value={otherValue}
            onChange={e => setChoice(e.target.value)}
            className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy bg-white min-h-[44px]"
          >
            <option value="">— Choose another inspection form —</option>
            {others.map(o => (
              <option key={o.value} value={o.value}>
                {o.value === '__misc' ? o.label : `${o.form_no} · ${o.label}`}
              </option>
            ))}
          </select>
        </div>

        <p className="flex items-start gap-2 text-xs text-gray-600">
          <Info size={14} className="mt-0.5 flex-shrink-0 text-pdi-navy/70" />
          <span>{rememberStatement(result, partNumber)}</span>
        </p>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-gray-100">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="px-4 py-2.5 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 min-h-[44px]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!selected || saving}
            className="flex items-center justify-center gap-1.5 px-5 py-2.5 text-sm bg-pdi-navy text-white rounded-lg hover:bg-pdi-navy-light disabled:opacity-50 min-h-[44px] font-medium"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            Confirm Selection
          </button>
        </div>
      </form>
    </Dialog>
  )
}
