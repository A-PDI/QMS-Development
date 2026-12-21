// Centralized application update manager. One instance per tab, started once
// from main.jsx; React reads its state through subscribe/snapshot
// (components/ApplicationUpdates.jsx). Pages never contain update logic.
//
// Outdated builds are recognized by buildId, so a redeploy of the same commit
// and a rollback are both detected. Signed-in users are always asked before a
// reload; on the sign-in screen the update is applied automatically.
import { getToken } from './auth'
import { ready, versionReader } from './releases'
import {
  CHECK_INTERVAL, REMIND_AFTER, decide, dueForCheck, reloadOutcome, retryDelay,
} from './updatePolicy'
import { authInProgress, busy, hasUnsavedWork, saveLoginDraft, setLeaving, workRevision } from './updateWork'

const meta = name => document.querySelector(`meta[name=${name}]`)?.content

// The build this tab is running. The HTML carries the release number Express
// assigned at startup; the bundle carries everything else from build time.
export const running = {
  ...__QMS_BUILD__,
  commit: __QMS_BUILD__.commit || null,
  version: meta('qms-version') || __QMS_BUILD__.version,
}

const read = versionReader()
const listeners = new Set()
let state = { phase: 'idle' }
let target            // newest deployed build seen, once verified
let snooze = null     // { buildId, until } from Remind Me Later
let remindTimer
let retryTimer
let failures = 0
let applying
let lastCheck = -Infinity
let loginMounted = false
let expired = false
let chunkError = false
let announced         // buildId this tab last told other tabs about
const verified = new Set()

// ── Reload loop guard ────────────────────────────────────────────────────────
const retryKey = 'qms-update-attempt'
let attempted = null
let justUpdated = false
try {
  attempted = JSON.parse(sessionStorage.getItem(retryKey))
  const outcome = reloadOutcome(attempted, running.buildId, Date.now())
  if (outcome === 'updated') {
    justUpdated = true
    sessionStorage.removeItem(retryKey)
  }
  // 'failed' or 'stale': keep the record; decide() holds off automatic retries
  // of that build until its cooldown ends.
  if (outcome === 'updated' || outcome === 'none') attempted = null
} catch { attempted = null /* storage unavailable or malformed */ }

export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
export const snapshot = () => state
function show(phase) {
  state = { phase, target, expired, chunkError }
  listeners.forEach(fn => fn())
}

// ── Other tabs ───────────────────────────────────────────────────────────────
// Tabs only nudge each other to check; each verifies the server itself and
// protects its own work.
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('qms-updates') : null
function tell(message) {
  try { channel?.postMessage(message) } catch { /* closed */ }
}
function heard({ data }) {
  if (!data || typeof data.buildId !== 'string') return
  if (data.type === 'snooze' && Number.isFinite(data.until)) {
    if (target?.buildId === data.buildId && state.phase === 'available') postpone(false, data.until)
    return
  }
  if ((data.type === 'detected' || data.type === 'running') && data.buildId !== running.buildId) {
    check({ reason: 'tab' })
  }
}

// ── Session expiry (api.js) ──────────────────────────────────────────────────
export function sessionExpired() {
  expired = true
  if (!applying) show('expired')
}

function failed() {
  setLeaving(false)
  if (target) attempted = { id: target.buildId, time: Date.now() }
  show('failed')
  return false
}

// Remind Me Later: hide this build's notice for 15 minutes in every tab. A
// newer build is announced right away.
export function postpone(broadcast = true, until = Date.now() + REMIND_AFTER) {
  if (!target) return show('idle')
  snooze = { buildId: target.buildId, until }
  if (broadcast) tell({ type: 'snooze', buildId: target.buildId, until })
  show('idle')
  clearTimeout(remindTimer)
  remindTimer = setTimeout(() => check({ reason: 'force' }), Math.max(0, until - Date.now()) + 1000)
}

// Return to Work from the confirmation or waiting screens.
export function cancelUpdate() {
  show(expired ? 'expired' : target && target.buildId !== running.buildId ? 'available' : 'idle')
}

export function dismissNotice() { show('idle') }

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const onLogin = () => loginMounted && !getToken()

async function apply(automatic, discardRevision) {
  if (!automatic && hasUnsavedWork() && workRevision() !== discardRevision) {
    show('confirm')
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
    // An automatic update was verified moments ago by check().
    if (!(automatic && verified.has(next.buildId)) && !await ready(next)) return failed()
  }
  // Wait for uploads and saves; never interrupt them. Return to Work leaves
  // this loop, and a paused (offline) request can't trap the user here.
  if (busy()) show('waiting')
  while (busy() && state.phase === 'waiting') await delay(200)
  if (!['checking', 'waiting'].includes(state.phase)) return false
  // Permission to discard doesn't extend to edits made while waiting.
  if (!automatic && hasUnsavedWork() && workRevision() !== discardRevision) {
    show('confirm')
    return false
  }
  if (automatic && (!onLogin() || authInProgress())) {
    show('available')
    return false
  }
  if (expired) {
    setLeaving(true)
    show('loading')
    setTimeout(failed, 12000)
    location.replace('/login')
    return false
  }
  try {
    sessionStorage.setItem(retryKey, JSON.stringify({ id: target.buildId, time: Date.now() }))
  } catch {
    // Without a durable loop guard, only a person may reload.
    if (automatic) return failed()
  }
  if (automatic) saveLoginDraft()
  setLeaving(true)
  show('loading')
  // If nothing has replaced this page by then, the reload failed.
  setTimeout(failed, 12000)
  // Same URL: route, query string (filters, search) and history state survive.
  location.reload()
  return false
}

// Update Now, Retry, Discard Changes and Update, and automatic updates.
export function update(automatic = false, discard = false) {
  if (state.phase === 'loading') return Promise.resolve(false)
  if (!applying) {
    applying = apply(automatic, discard ? workRevision() : 0)
      .catch(failed).finally(() => { applying = null })
  }
  return applying
}

function scheduleRetry() {
  clearTimeout(retryTimer)
  failures++
  const wait = retryDelay(failures)
  if (wait) retryTimer = setTimeout(() => check({ reason: 'retry' }), wait)
}

// Check the deployed build. Resolves true when sign-in may continue and false
// when the page is about to reload or must not proceed. Never rejects.
//   beforeLogin  called by the sign-in form right before authenticating
//   reason       wake | tab | interval | retry | force (see updatePolicy)
// Only a mounted sign-in screen may reload without asking. Losing a token in
// another tab must never turn an open editor into a logged-out auto-reload.
export async function check({ beforeLogin = false, reason = 'force' } = {}) {
  if (import.meta.env.DEV) return true
  if (applying) return applying
  if (['loading', 'confirm', 'waiting', 'checking'].includes(state.phase)) return !beforeLogin
  if (expired) return true
  if (!beforeLogin && !dueForCheck({ reason, now: Date.now(), lastCheck })) return true
  lastCheck = Date.now()
  try {
    const deployed = await read()
    if (applying) return applying
    if (expired || ['loading', 'confirm', 'waiting', 'checking'].includes(state.phase)) return !beforeLogin
    if (deployed && deployed.buildId !== running.buildId && !verified.has(deployed.buildId)) {
      // A new build counts only once the server serves its page and assets.
      // Until then (a deploy or instance swap in progress) say nothing.
      if (await ready(deployed)) verified.add(deployed.buildId)
      else {
        scheduleRetry()
        return true
      }
    }
    if (!deployed) {
      scheduleRetry()
      return true
    }
    failures = 0
    clearTimeout(retryTimer)
    if (snooze && (snooze.buildId !== deployed.buildId || Date.now() >= snooze.until)) {
      clearTimeout(remindTimer)
      snooze = null
    }
    const action = decide({
      running, deployed, chunkError, attempted, snooze, now: Date.now(),
      onLogin: onLogin(), hasWork: hasUnsavedWork(), beforeLogin, authBusy: authInProgress(),
    })
    target = action === 'current' || action === 'broken' ? null : deployed
    if (target && announced !== target.buildId) {
      announced = target.buildId
      tell({ type: 'detected', buildId: target.buildId })
    }
    switch (action) {
      case 'current':
        if (['available', 'failed'].includes(state.phase)) show('idle')
        return true
      case 'broken':
        show('failed')
        return true
      case 'stuck':
        if (snooze?.buildId !== deployed.buildId) show('failed')
        return true
      case 'reload':
        return update(true)
      case 'snoozed':
        if (state.phase === 'available') show('idle')
        return true
      default:
        show('available')
        // Never hold up sign-in: the signed-in user gets the notice instead.
        return true
    }
  } catch {
    // A version check must never break the page.
    scheduleRetry()
    return true
  }
}

// The sign-in screen checks as soon as it opens, before showing the form.
export function mountLogin(onReady) {
  loginMounted = true
  check().finally(onReady)
  return () => { loginMounted = false }
}

// Something the page needs failed to load: maybe its build was replaced.
export function staleAssets() {
  if (chunkError) return
  chunkError = true
  check()
}

const CHUNK_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|ChunkLoadError|Loading (?:CSS )?chunk \S+ failed|Unable to preload CSS/i
export function isChunkError(error) {
  return CHUNK_ERROR.test(String(error?.message || error || '')) || error?.name === 'ChunkLoadError'
}

// ── Lifecycle ────────────────────────────────────────────────────────────────
let stop = null
export function startChecks() {
  if (import.meta.env.DEV || stop) return stop || (() => {})
  const wake = () => { if (!document.hidden) check({ reason: 'wake' }) }
  const restored = event => {
    if (!event.persisted) return
    // Returning with Back to a page that was leaving for an update.
    if (state.phase === 'loading') {
      setLeaving(false)
      show('idle')
    }
    check()
  }
  const preloadError = event => {
    event.preventDefault()
    staleAssets()
  }
  const rejection = event => { if (isChunkError(event.reason)) staleAssets() }
  const resourceError = event => {
    const url = event.target?.src || event.target?.href || ''
    if (/\/assets\//.test(url) && ['SCRIPT', 'LINK'].includes(event.target.tagName)) staleAssets()
  }
  const online = () => check()
  const resume = () => check()
  const events = [
    [window, 'focus', wake], [document, 'visibilitychange', wake], [window, 'pageshow', restored],
    [document, 'resume', resume], [window, 'online', online], [window, 'vite:preloadError', preloadError],
    [window, 'unhandledrejection', rejection], [window, 'error', resourceError, true],
  ]
  for (const [target, name, fn, capture] of events) target.addEventListener(name, fn, capture)
  if (channel) channel.onmessage = heard
  // Hidden tabs skip the interval and check when they become visible again.
  const interval = setInterval(() => { if (!document.hidden) check({ reason: 'interval' }) }, CHECK_INTERVAL)
  tell({ type: 'running', buildId: running.buildId })
  if (justUpdated && getToken()) {
    show('updated')
    setTimeout(() => { if (state.phase === 'updated') show('idle') }, 6000)
  }
  check()
  stop = () => {
    for (const [target, name, fn, capture] of events) target.removeEventListener(name, fn, capture)
    if (channel) channel.onmessage = null
    clearInterval(interval)
    clearTimeout(retryTimer)
    clearTimeout(remindTimer)
    stop = null
  }
  return stop
}
