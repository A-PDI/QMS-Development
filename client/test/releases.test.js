import test from 'node:test'
import assert from 'node:assert/strict'
import { validBuild, versionReader } from '../src/lib/releases.js'
import { beginOperation, busy } from '../src/lib/updateWork.js'

const build = { version: '2.0.1', buildId: 'test-b', buildDate: new Date().toISOString() }

test('rejects missing and malformed release data', () => {
  assert.ok(validBuild(build))
  assert.ok(!validBuild(null))
  assert.ok(!validBuild({}))
  for (const invalid of [{ version: '2' }, { buildDate: 'soon' }, { buildId: '' }, { buildId: {} }]) {
    assert.ok(!validBuild({ ...build, ...invalid }))
  }
})

test('overlapping events share an uncached request and recover after errors', async t => {
  const read = versionReader()
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(build))
  assert.deepEqual(await Promise.all([read(), read()]), [build, build])
  assert.equal(fetch.mock.callCount(), 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.match(url, /^\/version\.json\?t=\d+$/)
  assert.equal(options.cache, 'no-store')
  for (const result of [() => Promise.reject(new Error('offline')), () => new Response('broken'), () => Response.json({}), () => new Response('', { status: 503 })]) {
    fetch.mock.mockImplementationOnce(result)
    assert.equal(await read(), null)
  }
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
