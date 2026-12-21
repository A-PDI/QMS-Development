// A conservative, per-tab guard. Many editors keep state outside native forms
// (disposition buttons, custom sections, camera shots and staged NCR photos).
let revision = 0
let operations = 0
let queryClient
let leaving = false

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

export function workRevision() {
  // Includes browser autofill that didn't dispatch input.
  return revision || (Array.from(document.querySelectorAll('[data-login] input')).some(el => el.value) ? 1 : 0)
}

// If a pending write fails after confirmation, require a fresh decision.
export function writeFailed() { revision++ }

export function resetLoginWork() { revision = 0 }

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

export function setLeaving(value) {
  leaving = value
  document.getElementById('root').inert = value
}
export function leavingForUpdate() { return leaving }
