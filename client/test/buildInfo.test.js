import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBuildInfo, gitCommit, packageVersion } from '../build-info.js'
import { validBuild } from '../src/lib/releases.js'

const clientDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function outsideGit(t, version = '1.4.0') {
  const dir = mkdtempSync(path.join(tmpdir(), 'qms-build-info-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }))
  return dir
}

test('build metadata has the published shape and passes the client validator', () => {
  const now = new Date('2026-12-21T19:00:00.123Z')
  const env = { RENDER_GIT_COMMIT: 'A1B2C3D4E5F60718293A4B5C6D7E8F9012345678' }
  const info = createBuildInfo({ dir: clientDir, env, now, random: 'abcd1234' })
  assert.deepEqual(Object.keys(info), ['version', 'buildId', 'buildDate', 'commit'])
  assert.equal(info.buildDate, '2026-12-21T19:00:00Z')
  assert.equal(info.commit, 'a1b2c3d')
  assert.equal(info.buildId, '20261221T190000Z-a1b2c3d-abcd1234')
  assert.equal(info.version, packageVersion(clientDir))
  assert.ok(validBuild(info))
})

test('every build gets a distinct identifier, even for the same commit and second', () => {
  const env = { RENDER_GIT_COMMIT: 'a1b2c3d4e5f6' }
  const now = new Date()
  const ids = new Set(Array.from({ length: 50 }, () => createBuildInfo({ dir: clientDir, env, now }).buildId))
  assert.equal(ids.size, 50)
})

test('commit comes from Render, then CI, then the checkout, else null', t => {
  assert.equal(gitCommit(clientDir, { RENDER_GIT_COMMIT: 'ffffffffffff', GITHUB_SHA: 'eeeeeeeeeeee' }), 'fffffff')
  assert.equal(gitCommit(clientDir, { GITHUB_SHA: 'eeeeeeeeeeee' }), 'eeeeeee')
  assert.match(gitCommit(clientDir, {}), /^[0-9a-f]{7}$/)
  // Malformed values are ignored rather than published.
  assert.match(gitCommit(clientDir, { RENDER_GIT_COMMIT: '<script>' }), /^[0-9a-f]{7}$/)
  const dir = outsideGit(t)
  assert.equal(gitCommit(dir, {}), null)
  const info = createBuildInfo({ dir, env: {} })
  assert.equal(info.commit, null)
  assert.match(info.buildId, /-nogit-/)
  assert.ok(validBuild(info))
})

test('a non-semver package version stops the build', t => {
  assert.throws(() => packageVersion(outsideGit(t, '1.4')), /MAJOR\.MINOR\.PATCH/)
})
