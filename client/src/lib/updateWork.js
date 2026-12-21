// The one place that knows whether this tab holds work an update could lose.
// Each tab answers only for itself, so updating one tab never discards another.
//
// Three signals, any of which blocks an unattended update and makes Update Now
// ask first:
//   1. A conservative activity guard. Many editors keep state outside native
//      forms (disposition buttons, custom sections, camera shots, staged NCR
//      photos), so any input, paste, drop or in-page button press counts.
//   2. Editors that track their own unsaved state register it (useUnsavedWork).
//   3. Typed values on the sign-in form.
// Critical operations (any non-GET API request, React Query mutations, photo
// processing, debounced autosaves) are tracked separately: an update waits for
// them to finish rather than interrupting them.
let revision = 0
let operations = 0
let queryClient
let leaving = false
let lastPath
const dirtyChecks = new Set()

export function installWorkGuard(client) {
  queryClient = client
  const mark = event => {
    if (event.target.closest?.('[data-update-ui]')) return
    if (event.type === 'click' && (!event.target.closest?.('button,[role=button],canvas') ||
        event.target.closest('nav,aside,[data-login]'))) return
    revision++
  }
  for (const name of ['input', 'change', 'drop', 'paste', 'click', 'dragstart']) {
    document.addEventListener(name, mark, true)
  }
}

// Register a function reporting whether a mounted editor has unsaved changes.
export function registerUnsaved(isDirty) {
  dirtyChecks.add(isDirty)
  return () => dirtyChecks.delete(isDirty)
}

function registeredDirty() {
  for (const isDirty of dirtyChecks) {
    try { if (isDirty()) return true } catch { return true }
  }
  return false
}

function loginTyped() {
  if (typeof document === 'undefined') return false
  // Includes browser autofill that didn't dispatch input.
  return Array.from(document.querySelectorAll('[data-login] input')).some(el => el.value)
}

// A non-zero token identifying the current state of unsaved work, or 0.
// "Discard Changes and Update" records the token it was given permission for;
// any later edit changes it and requires a new decision.
export function workRevision() {
  if (revision) return revision
  if (registeredDirty() || loginTyped()) return -1
  return 0
}

export function hasUnsavedWork() {
  return workRevision() !== 0
}

// If a pending write fails after confirmation, require a fresh decision.
export function writeFailed() { revision++ }

export function resetLoginWork() { revision = 0 }

// React Router unmounts the previous page on navigation, so whatever it held in
// memory is gone. Start counting afresh for the new page, unless a save is
// still running or a mounted editor still reports unsaved changes.
export function routeChanged(pathname) {
  if (lastPath !== undefined && pathname !== lastPath && !busy() && !registeredDirty()) revision = 0
  lastPath = pathname
}

export function beginOperation() {
  operations++
  let active = true
  return () => {
    if (active) operations--
    active = false
  }
}

export function busy() {
  return operations > 0 || queryClient?.isMutating() > 0
}

// While an update reload is underway, editors skip their beforeunload prompt
// (the user already confirmed) and the page ignores input.
export function setLeaving(value) {
  leaving = value
  const root = typeof document !== 'undefined' && document.getElementById('root')
  if (root) root.inert = value
}
export function leavingForUpdate() { return leaving }

// Sign-in is in progress (credential post, Microsoft token exchange). An
// update never reloads the page in the middle of it.
let authenticating = 0
export function beginAuth() {
  authenticating++
  let active = true
  return () => {
    if (active) authenticating--
    active = false
  }
}
export function authInProgress() { return authenticating > 0 }

// The typed email survives an update reload on the sign-in screen. The
// password is never stored.
const LOGIN_EMAIL = 'qms-login-email'
export function saveLoginDraft() {
  try {
    const email = document.querySelector('[data-login] input[type=email]')?.value
    if (email) sessionStorage.setItem(LOGIN_EMAIL, email)
  } catch { /* storage unavailable */ }
}
export function takeLoginDraft() {
  try {
    const email = sessionStorage.getItem(LOGIN_EMAIL)
    sessionStorage.removeItem(LOGIN_EMAIL)
    return email || ''
  } catch {
    return ''
  }
}
