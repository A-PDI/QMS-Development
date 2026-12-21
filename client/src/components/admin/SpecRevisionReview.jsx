import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, ArrowRight } from 'lucide-react'
import api from '../../lib/api'

/**
 * Admin → Part Specifications: specs saved on an earlier revision of a form
 * (GET /api/part-specs/revision-review).
 *
 * For each part number it shows the points that can be brought forward
 * unchanged, and the points that need review because the form changed — with
 * the earlier value, so the administrator can enter the right spec for the
 * current revision. Bringing forward copies compatible points only; it never
 * replaces a spec the current revision already has and never changes the
 * earlier revision.
 */

const STATUS = {
  ready: { label: 'Ready to bring forward', className: 'bg-green-100 text-green-800' },
  needs_review: { label: 'Needs review', className: 'bg-amber-100 text-amber-800' },
  up_to_date: { label: 'Up to date', className: 'bg-gray-100 text-gray-600' },
}

function PointList({ title, items, render, tone = 'text-gray-700' }) {
  if (!items?.length) return null
  return (
    <div>
      <div className={`text-[11px] font-semibold ${tone}`}>{title}</div>
      <ul className="mt-0.5 space-y-0.5">
        {items.map(i => <li key={i.key} className="text-xs text-gray-700">{render(i)}</li>)}
      </ul>
    </div>
  )
}

function PartRow({ form, part, onBringForward, busy }) {
  const [open, setOpen] = useState(part.status === 'needs_review')
  const status = STATUS[part.status] || STATUS.up_to_date
  return (
    <li className="border border-gray-200 rounded-lg bg-white">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2">
        <button type="button" onClick={() => setOpen(o => !o)} className="flex items-center gap-2 text-left flex-1 min-w-0 min-h-[40px]">
          {open ? <ChevronUp size={14} className="flex-shrink-0" /> : <ChevronDown size={14} className="flex-shrink-0" />}
          <span className="font-mono text-sm font-semibold text-pdi-navy break-all">{part.part_number}</span>
          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${status.className}`}>{status.label}</span>
        </button>
        <div className="flex items-center gap-3 text-xs text-gray-600">
          {part.apply.length > 0 && <span>{part.apply.length} to bring forward</span>}
          {part.review.length > 0 && <span className="text-amber-700">{part.review.length} to review</span>}
          {part.apply.length > 0 && (
            <button type="button" disabled={busy} onClick={() => onBringForward([part.part_number])}
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs border border-pdi-navy/30 text-pdi-navy rounded-lg hover:bg-pdi-frost disabled:opacity-50 min-h-[36px]">
              <ArrowRight size={12} /> Bring forward
            </button>
          )}
        </div>
      </div>
      {open && (
        <div className="px-3 pb-3 pt-1 space-y-2 border-t border-gray-100">
          <p className="text-[11px] text-gray-500">
            From Rev {part.source.revision || '—'} to Rev {form.revision || '—'} of {form.form_no}{part.description ? ` · ${part.description}` : ''}
          </p>
          <PointList title="Can be brought forward unchanged" items={part.apply} tone="text-green-800"
            render={i => <><span className="font-medium">{i.label}</span>: {i.value_text}</>} />
          <PointList title="Needs review — the form changed, so this spec is not copied" items={part.review} tone="text-amber-800"
            render={i => <><span className="font-medium">{i.label}</span>: was {i.value_text}. {i.detail} Enter the spec for this revision below.</>} />
          <PointList title="Reviewed — this revision has its own spec" items={part.resolved}
            render={i => <><span className="font-medium">{i.label}</span>: {i.current_text} (was {i.value_text})</>} />
          <PointList title="Kept — this revision already specifies these differently" items={part.kept}
            render={i => <><span className="font-medium">{i.label}</span>: {i.current_text} (Rev {part.source.revision || '—'}: {i.value_text})</>} />
          <PointList title="Not on this revision of the form" items={part.removed}
            render={i => <><span className="font-medium">{i.label}</span>: {i.value_text}</>} />
        </div>
      )}
    </li>
  )
}

export default function SpecRevisionReview({ showToast }) {
  const qc = useQueryClient()
  const [expanded, setExpanded] = useState(false)
  const { data: forms = [] } = useQuery({
    queryKey: ['part-specs', 'revision-review'],
    queryFn: async () => { const { data } = await api.get('/part-specs/revision-review'); return data.forms || [] },
  })
  const bring = useMutation({
    mutationFn: async ({ templateId, partNumbers }) => {
      const { data } = await api.post('/part-specs/revision-carry-forward', { template_id: templateId, part_numbers: partNumbers })
      return data.results || []
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['part-specs'] }),
  })

  const open = forms.map(f => ({ ...f, parts: f.parts.filter(p => p.status !== 'up_to_date') })).filter(f => f.parts.length)
  if (open.length === 0) return null
  const totalReady = open.reduce((n, f) => n + f.parts.filter(p => p.apply.length).length, 0)
  const totalReview = open.reduce((n, f) => n + f.parts.filter(p => p.review.length).length, 0)

  async function bringForward(form, partNumbers) {
    try {
      const results = await bring.mutateAsync({ templateId: form.template_id, partNumbers })
      const copied = results.reduce((n, r) => n + r.applied, 0)
      const review = results.reduce((n, r) => n + r.review, 0)
      showToast(`${copied} spec${copied === 1 ? '' : 's'} brought forward to ${form.form_no} Rev ${form.revision || '—'}${review ? ` · ${review} still to review` : ''}`, 'success')
    } catch (err) {
      showToast(err?.response?.data?.error || 'Could not bring the specs forward', 'error')
    }
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 sm:p-4 space-y-3">
      <button type="button" onClick={() => setExpanded(e => !e)} className="w-full flex items-start gap-2 text-left">
        <AlertTriangle size={16} className="text-amber-700 mt-0.5 flex-shrink-0" />
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-amber-900">Specifications saved on earlier form revisions</span>
          <span className="block text-xs text-amber-800 mt-0.5">
            {totalReady > 0 && `${totalReady} part number${totalReady === 1 ? '' : 's'} can be brought forward to the current revision. `}
            {totalReview > 0 && `${totalReview} part number${totalReview === 1 ? ' has' : 's have'} points to review because the form changed.`}
          </span>
        </span>
        {expanded ? <ChevronUp size={16} className="text-amber-800" /> : <ChevronDown size={16} className="text-amber-800" />}
      </button>
      {expanded && open.map(form => {
        const ready = form.parts.filter(p => p.apply.length).map(p => p.part_number)
        return (
          <div key={form.template_id} className="space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex-1 text-xs text-gray-700">
                <span className="font-semibold">{form.form_no} Rev {form.revision || '—'}</span>
                {' '}— specs from Rev {form.earlier.map(e => e.revision || '—').join(', ')}
              </div>
              {ready.length > 0 && (
                <button type="button" disabled={bring.isPending} onClick={() => bringForward(form, ready)}
                  className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs bg-pdi-navy text-white rounded-lg hover:bg-pdi-navy-light disabled:opacity-50 min-h-[40px]">
                  {bring.isPending ? <Loader2 size={13} className="animate-spin" /> : <ArrowRight size={13} />}
                  Bring forward all compatible specs ({ready.length})
                </button>
              )}
            </div>
            <ul className="space-y-2">
              {form.parts.map(p => (
                <PartRow key={p.part_number} form={form} part={p} busy={bring.isPending} onBringForward={(pns) => bringForward(form, pns)} />
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
