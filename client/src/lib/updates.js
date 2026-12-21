import { getToken } from './auth'
import { ready, versionReader } from './releases'
import { busy, setLeaving, workRevision } from './updateWork'

export const running = {
  ...__QMS_BUILD__,
  version: document.querySelector('meta[name=qms-version]')?.content || __QMS_BUILD__.version,
}
const read = versionReader()
const listeners = new Set()
let state = { phase: 'idle' }
let target
let postponed
let reminder
let remindAt = 0
let applying
let lastCheck = 0
let recentReload = false
let loginMounted = false
let expired = false
let chunkError = false
const retryKey = 'qms-update-attempt'
let attempted
try {
  attempted = JSON.parse(sessionStorage.getItem(retryKey))
  recentReload = attempted && Date.now() - attempted.time < 30000
  if (attempted?.id === running.buildId) {
    attempted = null
    sessionStorage.removeItem(retryKey)
  }
} catch { /* private browsing */ }

export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export const snapshot = () => state
function show(phase) {
  state = { phase, target, expired }
  listeners.forEach(fn => fn())
}

export function sessionExpired() {
  expired = true
  if (!applying) show('expired')
}

function failed() {
  setLeaving(false)
  attempted = { id: target?.buildId, time: Date.now() }
  show('failed')
  return false
}

export function postpone() {
  remindAt = Date.now() + 15 * 60_000
  postponed = target?.buildId
  show('idle')
  clearTimeout(reminder)
  reminder = setTimeout(() => {
    postponed = null
    check()
  }, 15 * 60_000)
}

export function cancelUpdate() {
  show(expired ? 'expired' : 'available')
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const onLogin = () => loginMounted && !getToken()

async function apply(automatic, discardRevision) {
  if (workRevision() && workRevision() !== discardRevision) {
    show(automatic ? 'available' : 'confirm')
    return false
  }
  show('checking')
  if (!expired) {
    const next = automatic ? target : await read()
    if (!next) return failed()
    target = next
    if (!chunkError && next.buildId === running.buildId) {
      show('idle')
      return true
    }
    if (!await ready(next)) return failed()
  }
  // Don't carry permission to discard across new edits. A paused mutation
  // (offline) may take indefinitely, so leave the user free to return to work.
  if (busy()) show('waiting')
  while (busy() && state.phase === 'waiting') await delay(200)
  if (!['checking', 'waiting'].includes(state.phase)) return false
  if (workRevision() && workRevision() !== discardRevision) {
    show(automatic ? 'available' : 'confirm')
    return false
  }
  if (expired) {
    setLeaving(true)
    show('loading')
    setTimeout(failed, 12000)
    location.replace('/login')
    return false
  }
  if (automatic && !onLogin()) {
    show('available')
    return false
  }
  try {
    sessionStorage.setItem(retryKey, JSON.stringify({ id: target.buildId, time: Date.now() }))
  } catch {
    // No durable loop guard: require a manual retry instead of auto-reloading.
    if (automatic) return failed()
  }
  setLeaving(true)
  show('loading')
  setTimeout(failed, 12000)
  location.reload()
  return false
}

export function update(automatic = false, discard = false) {
  if (state.phase === 'loading') return Promise.resolve(false)
  if (!applying) {
    applying = apply(automatic, discard ? workRevision() : 0)
      .catch(failed).finally(() => { applying = null })
  }
  return applying
}

// Only a mounted login form may initiate unattended navigation. Losing a JWT
// in another tab must never turn an open editor into a logged-out auto-reload.
export async function check(beforeLogin = false) {
  if (import.meta.env.DEV) return true
  if (applying) return applying
  if (state.phase === 'loading') return false
  if (['confirm', 'expired'].includes(state.phase)) return false
  lastCheck = Date.now()
  const deployed = await read()
  if (applying) return applying
  if (expired || ['loading', 'confirm'].includes(state.phase)) return false
  if (!deployed) return true
  if (postponed !== deployed.buildId || Date.now() >= remindAt) {
    clearTimeout(reminder)
    postponed = null
  }
  target = deployed
  if (deployed.buildId === running.buildId && !chunkError) {
    recentReload = false
    show('idle')
    return true
  }
  if (recentReload || attempted?.id === deployed.buildId) {
    recentReload = false
    attempted = { id: deployed.buildId }
    if (postponed !== deployed.buildId) show('failed')
    return true
  }
  if (onLogin() && !workRevision()) return update(true)
  if (onLogin() && beforeLogin) return update(false)
  if (postponed !== deployed.buildId) show(chunkError ? 'failed' : 'available')
  return !beforeLogin
}

export function mountLogin(onReady) {
  loginMounted = true
  check().finally(onReady)
  return () => { loginMounted = false }
}

export function startChecks() {
  if (import.meta.env.DEV) return
  const wake = () => {
    if (!document.hidden && Date.now() - lastCheck > 1000) check()
  }
  window.addEventListener('focus', wake)
  window.addEventListener('pageshow', event => { if (event.persisted) check() })
  document.addEventListener('visibilitychange', wake)
  document.addEventListener('resume', () => check())
  window.addEventListener('online', () => check())
  window.addEventListener('vite:preloadError', event => {
    event.preventDefault()
    chunkError = true
    show('failed')
    check()
  })
  setInterval(() => { if (!document.hidden) check() }, 5 * 60_000)
  check()
}
