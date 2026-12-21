// Build metadata for one Vite production build. Vite embeds it in the bundle
// (define) and emits it as dist/version.json, which Express serves from
// /api/version. One object feeds both, so the browser and the server always
// describe the same build.
//
// - version:   major.minor come from client/package.json. Express assigns the
//              patch number when the build is first started in production
//              (server/clientHosting.js), because Render builds from a
//              shallow clone and cannot see earlier releases.
// - buildId:   unique for every build, including a rebuild of the same commit.
//              Rollbacks reuse the old artifact, so they keep the old buildId.
// - buildDate: UTC, second precision.
// - commit:    short Git SHA when known, otherwise null.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SEMVER = /^\d+\.\d+\.\d+$/
const SHA = /^[0-9a-f]{7,40}$/i

export function packageVersion(dir) {
  const { version } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  if (!SEMVER.test(version || '')) {
    throw new Error(`client/package.json version "${version}" must be MAJOR.MINOR.PATCH`)
  }
  return version
}

// Render sets RENDER_GIT_COMMIT at build time; GitHub Actions sets GITHUB_SHA.
// Fall back to the local checkout, and to null outside a Git work tree.
export function gitCommit(dir, env = process.env) {
  for (const value of [env.RENDER_GIT_COMMIT, env.GITHUB_SHA]) {
    if (SHA.test(value || '')) return value.slice(0, 7).toLowerCase()
  }
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim()
    return SHA.test(sha) ? sha.slice(0, 7).toLowerCase() : null
  } catch {
    return null
  }
}

export function createBuildInfo({ dir, env = process.env, now = new Date(), random = randomBytes(4).toString('hex') } = {}) {
  const commit = gitCommit(dir, env)
  const buildDate = now.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const stamp = buildDate.replace(/[-:]/g, '')
  return {
    version: packageVersion(dir),
    buildId: `${stamp}-${commit || 'nogit'}-${random}`,
    buildDate,
    commit,
  }
}

// The development server never checks for updates; give it a fixed identity.
export function devBuildInfo(dir) {
  return { version: packageVersion(dir), buildId: 'dev', buildDate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), commit: gitCommit(dir) }
}
