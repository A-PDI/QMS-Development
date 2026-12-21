import { useState, useSyncExternalStore } from 'react'
import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { cancelUpdate, postpone, running, snapshot, subscribe, update } from '../lib/updates'

export default function ApplicationUpdates() {
  const { phase, target, expired } = useSyncExternalStore(subscribe, snapshot)
  const [details, setDetails] = useState(false)
  const loading = phase === 'loading' || phase === 'checking'
  const failed = phase === 'failed'
  const waiting = phase === 'waiting'
  const date = new Date(running.buildDate).toLocaleString()
  return (
    <div data-update-ui="" className="print:hidden">
      <div className="fixed z-30 text-right" style={{ bottom: 'env(safe-area-inset-bottom, 0px)', right: 'max(8px, env(safe-area-inset-right, 0px))' }}>
        {details && (
          <div id="build-info" className="rounded border bg-white shadow p-2 text-xs text-gray-600 break-all max-w-[90vw]">
            Built {date}<br />Build ID {running.buildId}
          </div>
        )}
        <button className="block ml-auto px-1 text-[11px] leading-5 text-gray-500 bg-gray-50 rounded"
          title={`Built ${date} · ${running.buildId}`} aria-expanded={details}
          onBlur={() => setDetails(false)} onClick={() => setDetails(!details)}>
          v{running.version}
        </button>
      </div>
      {phase !== 'idle' && phase !== 'confirm' && (
        <section role="status" className="fixed right-3 left-3 sm:left-auto sm:w-96 z-40 rounded-xl border border-pdi-steel bg-white p-4 shadow-lg text-sm text-pdi-charcoal max-h-[70dvh] overflow-auto"
          style={{ bottom: 'calc(1.75rem + env(safe-area-inset-bottom, 0px))' }}>
          <h2 className="font-semibold text-pdi-navy">
            {loading ? 'Updating Application…' : waiting ? 'Finishing your work' : failed ? 'Update unavailable' : expired ? 'Session expired' : 'Application Update Available'}
          </h2>
          <p className="my-2">
            {loading ? 'Please wait while the latest version is loaded.' :
              waiting ? 'Waiting for saves and uploads to finish.' :
              failed ? 'The application could not update. Check your connection and try again.' :
              expired ? 'Copy any unsaved work before signing in again.' :
              'A new version of the application is available. Please update to access the latest features and improvements.'}
          </p>
          {target && phase === 'available' && (
            <p className="text-xs text-gray-600">Current version: v{running.version}<br />Available version: v{target.version}</p>
          )}
          {!loading && (
            <div className="mt-3 flex gap-2 flex-wrap">
              {!waiting && <Button size="sm" onClick={() => update()}>{failed ? 'Retry' : expired ? 'Sign in again' : 'Update Now'}</Button>}
              {waiting ? <Button size="sm" variant="secondary" onClick={cancelUpdate}>Return to Work</Button> :
                !expired && <Button size="sm" variant="secondary" onClick={postpone}>Remind Me Later</Button>}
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
