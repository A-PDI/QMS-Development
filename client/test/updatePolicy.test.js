import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTO_RETRY_COOLDOWN, MIN_GAP, RELOAD_GRACE, decide, dueForCheck, reloadOutcome, retryDelay,
} from '../src/lib/updatePolicy.js'
import {
  beginAuth, authInProgress, hasUnsavedWork, registerUnsaved, resetLoginWork, routeChanged, workRevision, writeFailed,
} from '../src/lib/updateWork.js'

const A = { version: '1.0.1', buildId: 'build-A' }
const B = { version: '1.0.2', buildId: 'build-B' }
const now = 1_000_000_000

test('no update available: nothing happens', () => {
  assert.equal(decide({ running: A, deployed: A, now }), 'current')
  assert.equal(decide({ running: A, deployed: A, now, onLogin: true }), 'current')
})

test('an unreachable version endpoint leaves the application alone', () => {
  assert.equal(decide({ running: A, deployed: null, now, onLogin: true }), 'unknown')
})

test('a signed-in user is asked; a redeploy or rollback counts as a new build', () => {
  assert.equal(decide({ running: A, deployed: B, now }), 'notify')
  // Same version number, different build (rebuild of the same commit).
  assert.equal(decide({ running: A, deployed: { ...A, buildId: 'build-A2' }, now }), 'notify')
  // Rolled back to an older number.
  assert.equal(decide({ running: B, deployed: A, now }), 'notify')
})

test('the sign-in screen updates automatically, but not under typed credentials or during sign-in', () => {
  assert.equal(decide({ running: A, deployed: B, now, onLogin: true }), 'reload')
  assert.equal(decide({ running: A, deployed: B, now, onLogin: true, hasWork: true }), 'notify')
  assert.equal(decide({ running: A, deployed: B, now, onLogin: true, hasWork: true, beforeLogin: true }), 'reload')
  assert.equal(decide({ running: A, deployed: B, now, onLogin: true, authBusy: true }), 'notify')
})

test('Remind Me Later hides only that build, and only for its window', () => {
  const snooze = { buildId: 'build-B', until: now + 1 }
  assert.equal(decide({ running: A, deployed: B, now, snooze }), 'snoozed')
  assert.equal(decide({ running: A, deployed: B, now: now + 1, snooze }), 'notify')
  assert.equal(decide({ running: A, deployed: { ...B, buildId: 'build-C' }, now, snooze }), 'notify')
  assert.equal(decide({ running: A, deployed: B, now, snooze, chunkError: true }), 'notify')
})

test('a failed automatic reload is not retried automatically until the cooldown passes', () => {
  const attempted = { id: 'build-B', time: now }
  assert.equal(decide({ running: A, deployed: B, now, attempted, onLogin: true }), 'stuck')
  assert.equal(decide({ running: A, deployed: B, now: now + AUTO_RETRY_COOLDOWN, attempted, onLogin: true }), 'reload')
  // A different build is not held back by an older failure.
  assert.equal(decide({ running: A, deployed: { ...B, buildId: 'build-C' }, now, attempted, onLogin: true }), 'reload')
})

test('missing files from the current build are reported, not reloaded in a loop', () => {
  assert.equal(decide({ running: A, deployed: A, now, chunkError: true, onLogin: true }), 'broken')
  assert.equal(decide({ running: A, deployed: B, now, chunkError: true, onLogin: true }), 'reload')
})

test('the reload loop guard recognizes success, failure and stale records', () => {
  assert.equal(reloadOutcome(null, 'build-B', now), 'none')
  assert.equal(reloadOutcome({ id: 'build-B', time: now }, 'build-B', now), 'updated')
  assert.equal(reloadOutcome({ id: 'build-B', time: now }, 'build-A', now + RELOAD_GRACE - 1), 'failed')
  assert.equal(reloadOutcome({ id: 'build-B', time: now }, 'build-A', now + RELOAD_GRACE), 'stale')
})

test('bursts of browser events are throttled, forced checks are not', () => {
  assert.ok(!dueForCheck({ reason: 'wake', now: now + MIN_GAP.wake - 1, lastCheck: now }))
  assert.ok(dueForCheck({ reason: 'wake', now: now + MIN_GAP.wake, lastCheck: now }))
  assert.ok(dueForCheck({ reason: 'force', now, lastCheck: now }))
  assert.ok(dueForCheck({ reason: 'wake', now, lastCheck: -Infinity }))
})

test('failed checks retry a limited number of times with growing delays', () => {
  assert.equal(retryDelay(0), null)
  const delays = [1, 2, 3].map(retryDelay)
  assert.ok(delays.every((d, i) => d > (delays[i - 1] || 0)))
  assert.equal(retryDelay(4), null)
})

test('unsaved work: registered editors, failed writes and page changes', () => {
  resetLoginWork()
  routeChanged('/inspections')
  assert.equal(hasUnsavedWork(), false)
  let dirty = true
  const unregister = registerUnsaved(() => dirty)
  assert.equal(hasUnsavedWork(), true)
  const token = workRevision()
  // Still dirty: leaving the route must not clear the activity guard either.
  writeFailed()
  routeChanged('/ncrs/new')
  assert.notEqual(workRevision(), 0)
  assert.notEqual(workRevision(), token, 'a failed write needs a fresh decision')
  dirty = false
  routeChanged('/ncrs')
  assert.equal(hasUnsavedWork(), false)
  unregister()
  // A broken check errs toward protecting work.
  const bad = registerUnsaved(() => { throw new Error('unmounted') })
  assert.equal(hasUnsavedWork(), true)
  bad()
})

test('sign-in in progress is tracked and released exactly once', () => {
  const a = beginAuth()
  assert.ok(authInProgress())
  a()
  a()
  assert.ok(!authInProgress())
})
