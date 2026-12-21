import { useEffect, useMemo, useState } from 'react'
import { Search, Pencil, Trash2, History, Loader2, AlertTriangle, Plus } from 'lucide-react'
import { Dialog } from '../ui/dialog'
import { useTemplates } from '../../hooks/useTemplates'
import {
  usePartClassifications, usePartClassificationHistory, useUpdatePartClassification,
  useDeletePartClassification, useConfirmPartClassification,
} from '../../hooks/usePartClassification'
import { formatDate, formatDateTime } from '../../lib/utils'
import { MISC_FORM_NO } from '../../lib/partClassification'

/**
 * Admin → Part Types: the inspection type confirmed for each part number.
 *
 * Administrators and QC managers change or remove a saved type here, giving
 * a reason; every change is kept in the part's history. Removing a saved type
 * sends the part back to being matched from its description and catalogue
 * entry. Existing inspections keep the form they were created with.
 */

const SOURCE_LABELS = {
  user_confirmed: 'Confirmed at New Inspection',
  admin_correction: 'Corrected by an administrator',
}
const ACTION_LABELS = { confirmed: 'Confirmed', corrected: 'Corrected', removed: 'Removed' }
const REASON_MAX = 500

const formOptionLabel = (t) => (t.form_no === MISC_FORM_NO
  ? 'Miscellaneous — one-off inspection'
  : `${t.form_no} · ${String(t.title || '').split(/\s+[—–]\s+/).pop()}`)

function FormSelect({ id, value, onChange, templates }) {
  return (
    <select
      id={id}
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-pdi-navy min-h-[44px]"
    >
      <option value="">— Choose an inspection form —</option>
      {templates.map(t => <option key={t.form_no} value={t.form_no}>{formOptionLabel(t)}</option>)}
    </select>
  )
}

function ReasonField({ value, onChange }) {
  return (
    <div>
      <label htmlFor="part-type-reason" className="block text-xs font-semibold text-gray-700 mb-1">Reason <span className="text-red-400">*</span></label>
      <textarea
        id="part-type-reason"
        rows={2}
        maxLength={REASON_MAX}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder="Why is the saved type being changed?"
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy"
      />
    </div>
  )
}

function DialogButtons({ onCancel, disabled, busy, label, tone = 'navy' }) {
  const color = tone === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-pdi-navy hover:bg-pdi-navy-light'
  return (
    <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-gray-100">
      <button type="button" onClick={onCancel} disabled={busy}
        className="px-4 py-2.5 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 min-h-[44px]">Cancel</button>
      <button type="submit" disabled={disabled || busy}
        className={`flex items-center justify-center gap-1.5 px-5 py-2.5 text-sm text-white rounded-lg disabled:opacity-50 min-h-[44px] font-medium ${color}`}>
        {busy && <Loader2 size={14} className="animate-spin" />}{label}
      </button>
    </div>
  )
}

function PartSummary({ item }) {
  return (
    <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5">
      <dt className="text-xs font-semibold text-gray-500 pt-0.5">Part Number</dt>
      <dd className="font-mono font-semibold text-pdi-navy break-all">{item.part_number}</dd>
      <dt className="text-xs font-semibold text-gray-500 pt-0.5">Saved type</dt>
      <dd className="text-gray-800">{item.form_no} · {item.form_label}{!item.form_active && <span className="ml-1 text-red-600">(form retired)</span>}</dd>
    </dl>
  )
}

function ChangeDialog({ item, templates, onClose, showToast }) {
  const update = useUpdatePartClassification()
  const [formNo, setFormNo] = useState('')
  const [reason, setReason] = useState('')
  async function submit(e) {
    e.preventDefault()
    try {
      await update.mutateAsync({ id: item.id, form_no: formNo, reason: reason.trim() })
      showToast(`Saved type for ${item.part_number} changed to ${formNo}`, 'success')
      onClose()
    } catch (err) {
      showToast(err?.response?.data?.error || 'Could not change the saved type', 'error')
    }
  }
  return (
    <Dialog open onClose={update.isPending ? undefined : onClose} title="Change saved inspection type">
      <form onSubmit={submit} className="space-y-4">
        <PartSummary item={item} />
        <div>
          <label htmlFor="part-type-new-form" className="block text-xs font-semibold text-gray-700 mb-1">New inspection type</label>
          <FormSelect id="part-type-new-form" value={formNo} onChange={setFormNo} templates={templates.filter(t => t.form_no !== item.form_no)} />
        </div>
        <ReasonField value={reason} onChange={setReason} />
        <p className="text-xs text-gray-500">Future inspections of this part number use the new type. Existing inspections keep their form.</p>
        <DialogButtons onCancel={onClose} disabled={!formNo || !reason.trim()} busy={update.isPending} label="Save change" />
      </form>
    </Dialog>
  )
}

function RemoveDialog({ item, onClose, showToast }) {
  const remove = useDeletePartClassification()
  const [reason, setReason] = useState('')
  async function submit(e) {
    e.preventDefault()
    try {
      await remove.mutateAsync({ id: item.id, reason: reason.trim() })
      showToast(`Saved type for ${item.part_number} removed`, 'success')
      onClose()
    } catch (err) {
      showToast(err?.response?.data?.error || 'Could not remove the saved type', 'error')
    }
  }
  return (
    <Dialog open onClose={remove.isPending ? undefined : onClose} title="Remove saved inspection type">
      <form onSubmit={submit} className="space-y-4">
        <PartSummary item={item} />
        <p className="text-sm text-gray-600">
          The next inspection of this part number will work out its type from the description and part catalogue again, and ask if that is unclear.
        </p>
        <ReasonField value={reason} onChange={setReason} />
        <DialogButtons onCancel={onClose} disabled={!reason.trim()} busy={remove.isPending} label="Remove" tone="red" />
      </form>
    </Dialog>
  )
}

function HistoryDialog({ partNumber, onClose }) {
  const { data: history = [], isLoading } = usePartClassificationHistory(partNumber)
  return (
    <Dialog open onClose={onClose} title={`History · ${partNumber}`}>
      {isLoading ? (
        <div className="text-center text-gray-400 py-6 text-sm">Loading…</div>
      ) : history.length === 0 ? (
        <p className="text-sm text-gray-500">No changes recorded.</p>
      ) : (
        <ol className="space-y-2">
          {history.map(h => (
            <li key={h.id} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-semibold text-gray-800">{ACTION_LABELS[h.action] || h.action}</span>
                <span className="text-xs text-gray-500">{formatDateTime(h.created_at)} · {h.actor_name || '—'}</span>
              </div>
              <div className="text-xs text-gray-600 mt-0.5">
                {h.action === 'confirmed' && <>Saved as {h.new_form_no}</>}
                {h.action === 'corrected' && <>{h.old_form_no} → {h.new_form_no}</>}
                {h.action === 'removed' && <>Removed {h.old_form_no}</>}
                {h.description && <> · “{h.description}”</>}
              </div>
              {h.reason && <div className="text-xs text-gray-500 mt-0.5">Reason: {h.reason}</div>}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  )
}

function AddForm({ templates, showToast, onDone }) {
  const confirm = useConfirmPartClassification()
  const [partNumber, setPartNumber] = useState('')
  const [formNo, setFormNo] = useState('')
  async function submit(e) {
    e.preventDefault()
    try {
      await confirm.mutateAsync({ part_number: partNumber.trim(), form_no: formNo, description: '' })
      showToast(`Saved ${partNumber.trim()} as ${formNo}`, 'success')
      onDone()
    } catch (err) {
      const existing = err?.response?.data?.classification
      showToast(existing
        ? `${existing.part_number} is already saved as ${existing.form_no} — use Change instead`
        : (err?.response?.data?.error || 'Could not save'), 'error')
    }
  }
  return (
    <form onSubmit={submit} className="rounded-lg border border-pdi-navy/20 bg-pdi-frost/40 p-3 grid grid-cols-1 sm:grid-cols-[1fr,1.4fr,auto] gap-2 items-end">
      <div>
        <label htmlFor="add-type-pn" className="block text-xs font-semibold text-gray-700 mb-1">Part Number</label>
        <input id="add-type-pn" value={partNumber} onChange={e => setPartNumber(e.target.value)}
          className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-pdi-navy min-h-[44px]" />
      </div>
      <div>
        <label htmlFor="add-type-form" className="block text-xs font-semibold text-gray-700 mb-1">Inspection type</label>
        <FormSelect id="add-type-form" value={formNo} onChange={setFormNo} templates={templates} />
      </div>
      <button type="submit" disabled={!partNumber.trim() || !formNo || confirm.isPending}
        className="flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm bg-pdi-navy text-white rounded-lg hover:bg-pdi-navy-light disabled:opacity-50 min-h-[44px]">
        {confirm.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Save type
      </button>
    </form>
  )
}

export default function PartTypesTab({ showToast }) {
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [changing, setChanging] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [historyFor, setHistoryFor] = useState(null)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  const { data, isLoading } = usePartClassifications(debounced)
  const items = data?.classifications || []
  const { data: templatesData = [] } = useTemplates()
  const templates = useMemo(
    () => [...templatesData].sort((a, b) => {
      if (a.form_no === MISC_FORM_NO) return 1
      if (b.form_no === MISC_FORM_NO) return -1
      return String(a.form_no).localeCompare(String(b.form_no))
    }),
    [templatesData]
  )
  const retired = items.filter(i => !i.form_active).length

  const actions = (item) => (
    <div className="flex items-center gap-3">
      <button onClick={() => setChanging(item)} className="text-xs text-pdi-navy hover:underline flex items-center gap-1 min-h-[36px]"><Pencil size={12} /> Change</button>
      <button onClick={() => setHistoryFor(item.part_number)} className="text-xs text-gray-600 hover:underline flex items-center gap-1 min-h-[36px]"><History size={12} /> History</button>
      <button onClick={() => setRemoving(item)} className="text-xs text-red-500 hover:text-red-600 flex items-center gap-1 min-h-[36px]"><Trash2 size={12} /> Remove</button>
    </div>
  )
  const typeCell = (item) => (
    <>
      <div className="text-sm text-gray-800">{item.form_no} · {item.form_label}</div>
      {!item.form_active && (
        <div className="flex items-center gap-1 text-xs text-red-600 mt-0.5"><AlertTriangle size={12} /> Form retired — choose a new type</div>
      )}
    </>
  )
  const changedCell = (item) => (
    <>
      <div className="text-xs text-gray-700">{item.updated_by_name || item.confirmed_by_name || '—'} · {formatDate(item.updated_at)}</div>
      <div className="text-[11px] text-gray-400">{SOURCE_LABELS[item.source] || item.source}</div>
    </>
  )

  return (
    <div className="space-y-3 sm:space-y-4">
      <p className="text-sm text-gray-600">
        The inspection type confirmed for each part number. New inspections of these part numbers load this type without asking.
        Changing or removing one does not change existing inspections.
      </p>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <div className="relative flex-1 sm:max-w-md">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search part #, description, form…"
            aria-label="Search saved part types"
            className="w-full border border-gray-200 rounded-lg pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-pdi-navy min-h-[40px]"
          />
        </div>
        <button onClick={() => setAdding(a => !a)}
          className="flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 text-sm bg-pdi-navy text-white rounded-lg hover:bg-pdi-navy-light min-h-[40px]">
          <Plus size={15} /> Save a part type
        </button>
      </div>

      {adding && <AddForm templates={templates} showToast={showToast} onDone={() => setAdding(false)} />}

      {retired > 0 && (
        <p className="flex items-center gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          <AlertTriangle size={15} className="flex-shrink-0" />
          {retired} saved {retired === 1 ? 'type uses a form that is' : 'types use forms that are'} no longer active. Users are asked to choose a form for {retired === 1 ? 'that part' : 'those parts'} until the type is changed.
        </p>
      )}

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="text-center text-gray-400 py-10 text-sm">Loading…</div>
        ) : items.length === 0 ? (
          <div className="text-center text-gray-400 py-10 px-4 text-sm">
            {debounced ? 'No saved part types match your search' : 'No part types saved yet. They are saved when someone confirms a part’s inspection type at New Inspection.'}
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    {['Part Number', 'Saved Inspection Type', 'Description when saved', 'Last changed', ''].map(h => (
                      <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {items.map(item => (
                    <tr key={item.id} className={item.form_active ? 'hover:bg-gray-50' : 'bg-red-50/40'}>
                      <td className="px-4 py-3 font-mono text-sm font-semibold text-pdi-navy whitespace-nowrap">{item.part_number}</td>
                      <td className="px-4 py-3">{typeCell(item)}</td>
                      <td className="px-4 py-3 text-sm text-gray-600">{item.description || '—'}</td>
                      <td className="px-4 py-3">{changedCell(item)}</td>
                      <td className="px-4 py-3">{actions(item)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="md:hidden divide-y divide-gray-100">
              {items.map(item => (
                <div key={item.id} className={`px-3 py-3 ${item.form_active ? '' : 'bg-red-50/40'}`}>
                  <div className="font-mono text-sm font-semibold text-pdi-navy break-words">{item.part_number}</div>
                  <div className="mt-0.5">{typeCell(item)}</div>
                  {item.description && <div className="text-xs text-gray-500 mt-0.5 break-words">{item.description}</div>}
                  <div className="mt-1">{changedCell(item)}</div>
                  <div className="mt-1">{actions(item)}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {data && data.total > items.length && !debounced && (
        <p className="text-xs text-gray-500">Showing {items.length} of {data.total}. Search to find others.</p>
      )}

      {changing && <ChangeDialog item={changing} templates={templates} onClose={() => setChanging(null)} showToast={showToast} />}
      {removing && <RemoveDialog item={removing} onClose={() => setRemoving(null)} showToast={showToast} />}
      {historyFor && <HistoryDialog partNumber={historyFor} onClose={() => setHistoryFor(null)} />}
    </div>
  )
}
