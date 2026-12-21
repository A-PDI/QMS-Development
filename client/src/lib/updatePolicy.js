// Pure decisions for the update manager (updates.js), kept free of the DOM so
// they can be unit tested.

export const CHECK_INTERVAL = 5 * 60_000
export const REMIND_AFTER = 15 * 60_000
// How often a burst of browser events may trigger a request. Forced checks
// (sign-in, logout, reconnect, page restore, stale assets) skip this; they
// still share any request already in flight.
export const MIN_GAP = { wake: 15_000, tab: 3_000, interval: 0, retry: 0, force: 0 }
// A failed or unverifiable check retries a limited number of times, then
// waits for the next interval or browser event.
export const RETRY_DELAYS = [30_000, 60_000, 120_000]
// After an automatic reload fails to bring up a build, don't try that build
// again automatically for a while: the user gets a Retry button instead.
export const AUTO_RETRY_COOLDOWN = 10 * 60_000
// A reload that lands back on the old build within this window failed.
export const RELOAD_GRACE = 30_000

export function retryDelay(failures) {
  return failures >= 1 && failures <= RETRY_DELAYS.length ? RETRY_DELAYS[failures - 1] : null
}

export function dueForCheck({ reason = 'force', now, lastCheck }) {
  return now - lastCheck >= (MIN_GAP[reason] ?? 0)
}

// What a tab should do about the build the server reports.
//   unknown   no usable answer: keep running, retry later
//   current   this tab runs the deployed build
//   broken    current build, but some of its files failed to load
//   stuck     an automatic reload to this build already failed recently
//   reload    logged out and safe: update without asking
//   snoozed   the user chose Remind Me Later for this build
//   notify    ask the user
export function decide({
  running, deployed, chunkError = false, attempted = null, snooze = null, now,
  onLogin = false, hasWork = false, beforeLogin = false, authBusy = false,
}) {
  if (!deployed) return 'unknown'
  if (deployed.buildId === running.buildId) return chunkError ? 'broken' : 'current'
  if (attempted?.id === deployed.buildId && now - (attempted.time || 0) < AUTO_RETRY_COOLDOWN) return 'stuck'
  // On the sign-in screen, typed credentials only block a background reload.
  // Pressing Sign In updates first; the email is restored afterward.
  if (onLogin && !authBusy && (!hasWork || beforeLogin)) return 'reload'
  // A snooze can't hide the prompt once this build's files start failing.
  if (!chunkError && snooze?.buildId === deployed.buildId && now < snooze.until) return 'snoozed'
  return 'notify'
}

// The loop guard written just before an update reload, read on the next load.
export function reloadOutcome(attempted, runningBuildId, now) {
  if (!attempted?.id) return 'none'
  if (attempted.id === runningBuildId) return 'updated'
  return now - (attempted.time || 0) < RELOAD_GRACE ? 'failed' : 'stale'
}
