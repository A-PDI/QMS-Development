import test from 'node:test'
import assert from 'node:assert/strict'
import { validBuild, versionReader } from '../src/lib/releases.js'
import { beginOperation, busy } from '../src/lib/updateWork.js'

const build = { version: '2.0.1', buildId: 'test-b', buildDate: new Date().toISOString(), commit: 'a1b2c3d' }
const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })

test('rejects missing and malformed release data', () => {
  assert.ok(validBuild(build))
  assert.ok(validBuild({ ...build, commit: null }))
  assert.ok(validBuild({ ...build, commit: undefined }))
  assert.ok(!validBuild(null))
  assert.ok(!validBuild({}))
  for (const invalid of [{ version: '2' }, { buildDate: 'soon' }, { buildId: '' }, { buildId: {} },
    { commit: 'xyz' }, { commit: 42 }, { buildId: 'a b' }]) {
    assert.ok(!validBuild({ ...build, ...invalid }), JSON.stringify(invalid))
  }
})

test('overlapping events share one uncached /api/version request and recover after errors', async t => {
  const read = versionReader()
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(build))
  assert.deepEqual(await Promise.all([read(), read()]), [build, build])
  assert.equal(fetch.mock.callCount(), 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.match(url, /^\/api\/version\?t=\d+$/)
  assert.equal(options.cache, 'no-store')
  // Each failure falls back to the legacy URL, which fails the same way.
  for (const result of [() => new Response('broken', { headers: { 'content-type': 'application/json' } }),
    () => Response.json({}), () => new Response('', { status: 503 }), html]) {
    fetch.mock.mockImplementation(result)
    assert.equal(await read(), null)
  }
  fetch.mock.mockImplementation(async () => Response.json(build))
  assert.deepEqual(await read(), build)
})

test('a network failure does not wait for the legacy URL as well', async t => {
  const read = versionReader()
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch') })
  assert.equal(await read(), null)
  assert.equal(fetch.mock.callCount(), 1)
})

test('a rollback to a build without /api/version is still read from /version.json', async t => {
  const read = versionReader()
  const old = { version: '1.0.1', buildId: 'old-build', buildDate: '2026-12-21T19:00:00.000Z' }
  // The old server answers unknown paths with its SPA page.
  const fetch = t.mock.method(globalThis, 'fetch', async url => url.startsWith('/api/version') ? html() : Response.json(old))
  assert.deepEqual(await read(), { ...old, commit: null })
  assert.match(fetch.mock.calls[1].arguments[0], /^\/version\.json\?t=\d+$/)
})

test('a slow server times out instead of holding up sign-in', async t => {
  const read = versionReader({ timeout: 50 })
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  const started = Date.now()
  assert.equal(await read(), null)
  assert.ok(Date.now() - started < 1000)
})

test('only published fields are kept', async t => {
  const read = versionReader()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...build, released: true, secret: 'x' }))
  assert.deepEqual(await read(), build)
})

test('overlapping operations must all finish, even when one is cancelled twice', () => {
  const a = beginOperation()
  const b = beginOperation()
  a()
  a()
  assert.ok(busy())
  b()
  assert.ok(!busy())
})
