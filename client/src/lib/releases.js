export function validBuild(value) {
  return typeof value?.version === 'string' && /^\d+\.\d+\.\d+$/.test(value.version) &&
    typeof value.buildId === 'string' && /^[\w.-]{1,128}$/.test(value.buildId) &&
    typeof value.buildDate === 'string' && /^\d{4}-\d\d-\d\dT/.test(value.buildDate) &&
    Number.isFinite(Date.parse(value.buildDate))
}

export function versionReader() {
  let pending
  return () => {
    if (!pending) {
      pending = read().catch(() => null).finally(() => { pending = null })
    }
    return pending
  }
}

async function read() {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 3500)
  try {
    const res = await fetch('/version.json?t=' + Date.now(), {
      cache: 'no-store', signal: controller.signal, redirect: 'error',
    })
    if (!res.ok) return null
    const value = await res.json()
    return validBuild(value) ? value : null
  } finally {
    clearTimeout(timeout)
  }
}

// Validate the actual route and referenced assets before leaving a working UI.
export async function ready(build) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  const options = { cache: 'no-store', signal: controller.signal, redirect: 'error' }
  try {
    const response = await fetch(location.href, options)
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
