// Reading and verifying deployed build metadata. No React, no app state: the
// update manager (updates.js) decides what to do with the result.

export const VERSION_URL = '/api/version'
// Builds made before /api/version existed only serve /version.json. Asking for
// it as a fallback keeps a rollback to one of those builds detectable.
export const LEGACY_VERSION_URL = '/version.json'

export function validBuild(value) {
  return typeof value?.version === 'string' && /^\d+\.\d+\.\d+$/.test(value.version) &&
    typeof value.buildId === 'string' && /^[\w.-]{1,128}$/.test(value.buildId) &&
    typeof value.buildDate === 'string' && /^\d{4}-\d\d-\d\dT/.test(value.buildDate) &&
    Number.isFinite(Date.parse(value.buildDate)) &&
    (value.commit == null || (typeof value.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(value.commit)))
}

// Only the published fields, so nothing else a server returns is trusted.
function pick({ version, buildId, buildDate, commit }) {
  return { version, buildId, buildDate, commit: commit || null }
}

// Overlapping callers share one request. Failures resolve to null and are
// never thrown, so a version check can't break the page.
export function versionReader({ timeout = 3500 } = {}) {
  let pending
  return () => {
    if (!pending) {
      pending = read(timeout).catch(() => null).finally(() => { pending = null })
    }
    return pending
  }
}

async function readOne(url, signal) {
  const res = await fetch(url + '?t=' + Date.now(), {
    cache: 'no-store', signal, redirect: 'error', headers: { Accept: 'application/json' },
  })
  if (!res.ok) return null
  if (!(res.headers.get('content-type') || '').includes('json')) return null
  const value = await res.json()
  return validBuild(value) ? pick(value) : null
}

async function read(ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    try {
      const build = await readOne(VERSION_URL, controller.signal)
      if (build) return build
    } catch (error) {
      // A network failure or timeout applies to both URLs: don't wait twice.
      if (controller.signal.aborted || error instanceof TypeError) return null
    }
    return await readOne(LEGACY_VERSION_URL, controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

// Before leaving a working page, confirm the server now serves the expected
// build for this route and that its entry assets exist. This catches a deploy
// that is half-finished, an instance swap in progress, and a broken artifact.
export async function ready(build) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  const options = { cache: 'no-store', signal: controller.signal, redirect: 'error' }
  try {
    const response = await fetch(location.href, { ...options, headers: { Accept: 'text/html' } })
    if (!response.ok) return false
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html')
    if (doc.querySelector('meta[name=qms-buildId]')?.content !== build.buildId ||
        doc.querySelector('meta[name=qms-version]')?.content !== build.version) return false
    const assets = [...doc.querySelectorAll('script[src],link[rel=stylesheet]')]
      .map(el => el.getAttribute('src') || el.getAttribute('href'))
      .filter(url => url?.startsWith('/assets/'))
    if (!assets.some(url => url.endsWith('.js'))) return false
    const checks = await Promise.all(assets.map(async url => {
      const res = await fetch(url, { ...options, method: 'HEAD' })
      return res.ok && (res.headers.get('content-type') || '').includes(url.endsWith('.js') ? 'javascript' : 'text/css')
    }))
    return checks.every(Boolean)
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}
