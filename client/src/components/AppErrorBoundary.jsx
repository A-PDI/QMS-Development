import { Component } from 'react'
import { Button } from './ui/button'
import { isChunkError, staleAssets } from '../lib/updates'

// Last line of defence against a blank screen. A render error, including a
// lazy-loaded module that vanished in a new deployment, shows a recovery card
// instead. The update notice has its own quiet boundary and keeps working.
export default class AppErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[App] Render error', error, info?.componentStack)
    if (isChunkError(error)) staleAssets()
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    // Around non-essential UI: drop it rather than take the page down.
    if (this.props.quiet) return null
    const stale = isChunkError(error)
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div role="alert" className="bg-white rounded-xl border border-pdi-steel shadow-lg w-full max-w-md p-6 text-sm text-pdi-charcoal">
          <h1 className="text-lg font-semibold text-pdi-navy">
            {stale ? 'Application Update Required' : 'Something went wrong'}
          </h1>
          <p className="mt-2">
            {stale
              ? 'Part of the application could not be loaded, usually because a newer version was deployed. Reload to continue with the latest version.'
              : 'This page could not be displayed. Reloading the application usually resolves this.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => location.reload()}>Reload Application</Button>
            <Button variant="secondary" onClick={() => location.assign('/')}>Go to Dashboard</Button>
          </div>
        </div>
      </div>
    )
  }
}
