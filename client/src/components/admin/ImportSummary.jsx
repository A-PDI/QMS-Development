import { useState } from 'react'
import { X, ChevronDown, ChevronUp } from 'lucide-react'

/**
 * The result of a part catalogue import (POST /api/part-specs/import):
 * how many rows were imported, and each ambiguous, unmatched, rejected or
 * warned row with its reason. Ambiguous and unmatched rows were not imported.
 */

const GROUPS = [
  { key: 'ambiguous', title: 'Ambiguous — not imported', hint: 'The Product Type could be more than one form. Correct the Product Type and import these rows again.', tone: 'amber' },
  { key: 'unmatched', title: 'Unmatched — not imported', hint: 'No active form matches the Product Type.', tone: 'amber' },
  { key: 'rejected', title: 'Rejected', hint: 'These rows could not be read or saved.', tone: 'red' },
  { key: 'warnings', title: 'Imported with a warning', hint: '', tone: 'gray' },
]
const TONES = {
  amber: 'border-amber-200 bg-amber-50 text-amber-900',
  red: 'border-red-200 bg-red-50 text-red-900',
  gray: 'border-gray-200 bg-gray-50 text-gray-800',
}

/** One-line summary, also used for the toast after an import. */
export function summariseImport(r) {
  if (!r) return ''
  const parts = []
  const imported = r.imported ?? ((r.created || 0) + (r.updated || 0))
  if (imported) parts.push(`${imported} imported${r.created || r.updated ? ` (${r.created || 0} added, ${r.updated || 0} updated)` : ''}`)
  const counts = r.counts || {}
  if (counts.ambiguous) parts.push(`${counts.ambiguous} ambiguous`)
  if (counts.unmatched) parts.push(`${counts.unmatched} unmatched`)
  if (counts.rejected) parts.push(`${counts.rejected} rejected`)
  if (counts.warnings) parts.push(`${counts.warnings} ${counts.warnings === 1 ? 'warning' : 'warnings'}`)
  if (!r.counts && r.skipped) parts.push(`${r.skipped} skipped`)
  return parts.length ? parts.join(' · ') : 'No rows processed'
}

function Group({ group, rows, total }) {
  const [open, setOpen] = useState(group.key !== 'warnings' || total <= 5)
  return (
    <div className={`rounded-lg border ${TONES[group.tone]}`}>
      <button type="button" onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left min-h-[40px]">
        <span className="text-xs font-semibold">{group.title} ({total})</span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>
      {open && (
        <div className="px-3 pb-2.5">
          {group.hint && <p className="text-[11px] opacity-80 mb-1.5">{group.hint}</p>}
          <ul className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
            {rows.map((r, i) => (
              <li key={`${r.row}-${i}`} className="text-xs bg-white/70 rounded border border-black/5 px-2 py-1.5">
                <div className="flex flex-wrap gap-x-2">
                  <span className="text-gray-500">Row {r.row}</span>
                  <span className="font-mono font-semibold">{r.part_number || '(no part number)'}</span>
                  {r.product_type !== undefined && <span className="text-gray-600">Product Type: “{r.product_type || '—'}”</span>}
                </div>
                <div className="mt-0.5 text-gray-700">{r.reason}</div>
              </li>
            ))}
          </ul>
          {total > rows.length && <p className="text-[11px] mt-1 opacity-80">…and {total - rows.length} more</p>}
        </div>
      )}
    </div>
  )
}

export default function ImportSummary({ result, onClose }) {
  if (!result) return null
  const counts = result.counts || {}
  const groups = GROUPS.filter(g => (counts[g.key] || 0) > 0)
  return (
    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2.5 text-xs space-y-2" role="status">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-gray-700">Last import: {summariseImport(result)}</span>
        <button onClick={onClose} aria-label="Dismiss import summary" className="text-gray-400 hover:text-gray-600 p-1"><X size={14} /></button>
      </div>
      {groups.map(g => <Group key={g.key} group={g} rows={result[g.key] || []} total={counts[g.key]} />)}
      {/* Results from a server without the categorised summary. */}
      {!result.counts && Array.isArray(result.errors) && result.errors.length > 0 && (
        <ul className="space-y-0.5 text-amber-700 max-h-32 overflow-y-auto">
          {result.errors.map((e, i) => <li key={i}>• {e}</li>)}
        </ul>
      )}
    </div>
  )
}
