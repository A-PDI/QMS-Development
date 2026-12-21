import { useEffect, useRef } from 'react'
import { registerUnsaved } from '../lib/updateWork'

// Tell the update manager this page holds unsaved changes. Pass the editor's
// own dirty state; the registration ends when the page unmounts.
export function useUnsavedWork(dirty) {
  const current = useRef(dirty)
  current.current = dirty
  useEffect(() => registerUnsaved(() => Boolean(current.current)), [])
}
