import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MsalProvider } from '@azure/msal-react'
import { ToastProvider } from './contexts/ToastContext'
import { msalInstance, isEntraConfigured } from './lib/msalConfig'
import { installWorkGuard } from './lib/updateWork'
import { startChecks } from './lib/updates'
import ApplicationUpdates from './components/ApplicationUpdates'
import AppErrorBoundary from './components/AppErrorBoundary'
import App from './App'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 0,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
})

// One update manager per tab, started outside React so Strict Mode's double
// effects can't start it twice. startChecks() is idempotent.
installWorkGuard(queryClient)
startChecks()

const appTree = (
  <QueryClientProvider client={queryClient}>
    <ToastProvider>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
      <AppErrorBoundary quiet>
        <ApplicationUpdates />
      </AppErrorBoundary>
    </ToastProvider>
  </QueryClientProvider>
)

// Only wrap with MsalProvider when Entra credentials are configured.
// Without credentials (local demo mode) the app falls back to email/password login
// and MsalProvider is not mounted — so useMsal() must never be called unconditionally.
const root = isEntraConfigured && msalInstance
  ? <MsalProvider instance={msalInstance}>{appTree}</MsalProvider>
  : appTree

createRoot(document.getElementById('root')).render(
  <StrictMode>{root}</StrictMode>
)
