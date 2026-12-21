import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '../lib/api'

// Which form a part needs: { status: 'confirmed' | 'matched' | 'prompt', reason,
// source, template, candidates, suggest_misc, message, classification, ... }.
// A plain function rather than a query so the New Inspection page decides
// exactly when it runs and can cancel a superseded request.
export async function resolvePartClassification(partNumber, description, { signal } = {}) {
  const params = new URLSearchParams({ part_number: partNumber })
  if (description) params.set('description', description)
  const { data } = await api.get(`/part-classifications/resolve?${params}`, { signal })
  return data
}

const invalidate = (qc) => qc.invalidateQueries({ queryKey: ['part-classifications'] })

// Save the inspection type a user confirmed. A 409 response carries the
// classification someone else saved first (err.response.data.classification).
export function useConfirmPartClassification() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ part_number, form_no, description }) => {
      const { data } = await api.post('/part-classifications', { part_number, form_no, description })
      return data.classification
    },
    onSuccess: () => invalidate(qc),
  })
}

// Admin / QC manager: list saved inspection types.
export function usePartClassifications(search = '') {
  const q = (search || '').trim()
  return useQuery({
    queryKey: ['part-classifications', 'list', q],
    queryFn: async () => {
      const params = new URLSearchParams()
      if (q) params.set('search', q)
      const { data } = await api.get(`/part-classifications?${params}`)
      return data
    },
    keepPreviousData: true,
  })
}

// Admin / QC manager: every change to one part number's saved type.
export function usePartClassificationHistory(partNumber, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['part-classifications', 'history', partNumber || ''],
    queryFn: async () => {
      const { data } = await api.get(`/part-classifications/history?${new URLSearchParams({ part_number: partNumber })}`)
      return data.history || []
    },
    enabled: enabled && !!partNumber,
  })
}

// Admin / QC manager: change a saved type (reason required).
export function useUpdatePartClassification() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, form_no, reason }) => {
      const { data } = await api.patch(`/part-classifications/${id}`, { form_no, reason })
      return data.classification
    },
    onSuccess: () => invalidate(qc),
  })
}

// Admin / QC manager: remove a saved type, returning the part to automatic matching.
export function useDeletePartClassification() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, reason }) => {
      const { data } = await api.delete(`/part-classifications/${id}`, { data: { reason } })
      return data
    },
    onSuccess: () => invalidate(qc),
  })
}
