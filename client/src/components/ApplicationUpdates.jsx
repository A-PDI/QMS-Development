import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { cancelUpdate, dismissNotice, postpone, running, snapshot, subscribe, update } from '../lib/updates'

function formatLocal(iso) {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  try {
    // dateStyle/timeStyle can't be combined with timeZoneName.
    return date.toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    })
  } catch {
    return date.toString()
  }
}
const formatUtc = iso => String(iso).replace('T', ' ').replace(/(\.\d+)?Z$/, ' UTC')
const localIsUtc = iso => new Date(iso).getTimezoneOffset() === 0

// The version this tab is running, bottom-right on every screen. Hover or
// focus shows the build details; a click (or tap) pins them open.
function VersionBadge() {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const box = useRef(null)
  const open = hovered || pinned

  useEffect(() => {
    if (!open) return
    const outside = e => { if (!box.current?.contains(e.target)) setPinned(false) }
    const escape = e => {
      if (e.key !== 'Escape') return
      setPinned(false)
      setHovered(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div ref={box} className="fixed z-30 flex flex-col items-end"
      style={{ bottom: 'env(safe-area-inset-bottom, 0px)', right: 'max(8px, env(safe-area-inset-right, 0px))' }}
      // Hover is a mouse affordance; touch screens use the tap to pin.
      onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={e => { if (e.pointerType === 'mouse') setHovered(false) }}>
      {open && (
        <div id="build-info" role="tooltip"
          className="mb-1 w-72 max-w-[calc(100vw-16px)] rounded-lg border border-pdi-steel bg-white p-3 text-xs text-pdi-charcoal shadow-lg">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-gray-500">Application version</dt>
            <dd className="font-medium text-pdi-navy">v{running.version}</dd>
            <dt className="text-gray-500">Build date</dt>
            <dd>
              {formatLocal(running.buildDate)}
              {!localIsUtc(running.buildDate) && <><br /><span className="text-gray-500">{formatUtc(running.buildDate)}</span></>}
            </dd>
            {running.commit && <>
              <dt className="text-gray-500">Commit</dt>
              <dd className="font-mono">{running.commit}</dd>
            </>}
            <dt className="text-gray-500">Build ID</dt>
            <dd className="font-mono break-all text-[10px] leading-4 text-gray-500">{running.buildId}</dd>
          </dl>
        </div>
      )}
      <button type="button" data-version-badge=""
        className="px-1.5 text-[11px] leading-5 text-gray-500 bg-gray-50/90 rounded-t hover:text-pdi-navy focus:outline-none focus-visible:ring-2 focus-visible:ring-pdi-navy"
        aria-label={`Application version ${running.version}. Show build details`}
        aria-expanded={open} aria-describedby={open ? 'build-info' : undefined}
        onFocus={() => setHovered(true)} onBlur={() => setHovered(false)}
        onClick={() => setPinned(p => !p)}>
        v{running.version}
      </button>
    </div>
  )
}

const COPY = {
  available: ['Application Update Available', 'A new version of the application is available. Please update to access the latest features and improvements.'],
  checking: ['Updating Application…', 'Please wait while the latest version is loaded.'],
  loading: ['Updating Application…', 'Please wait while the latest version is loaded.'],
  waiting: ['Finishing your work', 'The update will continue when saves and uploads in progress have finished.'],
  failed: ['Update Unsuccessful', 'The latest version could not be loaded. Check your connection and try again. Your work on this page has not been changed.'],
  broken: ['Application Could Not Load Completely', 'Part of the application failed to load. Check your connection and try again.'],
  expired: ['Session Expired', 'Copy any unsaved work before signing in again.'],
  updated: ['Application Updated', ''],
}

export default function ApplicationUpdates() {
  const { phase, target, expired, chunkError } = useSyncExternalStore(subscribe, snapshot)
  const key = phase === 'failed' && chunkError && !target ? 'broken' : phase
  const copy = COPY[key]
  const busy = phase === 'loading' || phase === 'checking'

  return (
    <div data-update-ui="" className="print:hidden">
      <VersionBadge />
      {copy && phase !== 'confirm' && (
        <section role="status" aria-live="polite" aria-labelledby="update-title"
          className="fixed right-3 left-3 sm:left-auto sm:w-96 z-40 rounded-xl border border-pdi-steel bg-white p-4 shadow-lg text-sm text-pdi-charcoal max-h-[70dvh] overflow-auto"
          style={{ bottom: 'calc(1.75rem + env(safe-area-inset-bottom, 0px))' }}>
          <div className="flex items-start justify-between gap-2">
            <h2 id="update-title" className="font-semibold text-pdi-navy">{copy[0]}</h2>
            {phase === 'updated' && (
              <button type="button" onClick={dismissNotice} aria-label="Dismiss" className="-m-1 p-1 rounded text-gray-400 hover:text-pdi-charcoal">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <p className="my-2">
            {phase === 'updated' ? `You are now using v${running.version}.` : copy[1]}
          </p>
          {busy && (
            <div className="mt-2 h-1 w-full overflow-hidden rounded bg-pdi-frost" aria-hidden="true">
              <div className="h-full w-1/3 animate-pulse rounded bg-pdi-navy" />
            </div>
          )}
          {target && (phase === 'available' || phase === 'failed') && (
            <p className="text-xs text-gray-600">
              Current version: v{running.version}<br />Available version: v{target.version}
            </p>
          )}
          {!busy && phase !== 'updated' && (
            <div className="mt-3 flex gap-2 flex-wrap">
              {phase === 'waiting' ? (
                <Button size="sm" variant="secondary" onClick={cancelUpdate}>Return to Work</Button>
              ) : (
                <>
                  <Button size="sm" onClick={() => update()}>
                    {phase === 'failed' ? 'Retry' : expired ? 'Sign In Again' : 'Update Now'}
                  </Button>
                  {!expired && target && (
                    <Button size="sm" variant="secondary" onClick={() => postpone()}>Remind Me Later</Button>
                  )}
                  {phase === 'failed' && !target && (
                    <Button size="sm" variant="secondary" onClick={dismissNotice}>Dismiss</Button>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}
      <Dialog open={phase === 'confirm'} title="Unsaved Changes" onClose={cancelUpdate}>
        <p className="text-sm text-pdi-charcoal">You have unsaved changes that may be lost if the application updates now. Please save your work before continuing.</p>
        <div className="flex flex-wrap gap-2 mt-4">
          <Button autoFocus onClick={cancelUpdate}>Return to Work</Button>
          <Button variant="danger" onClick={() => update(false, true)}>Discard Changes and Update</Button>
        </div>
      </Dialog>
    </div>
  )
}
