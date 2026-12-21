'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA = /^[0-9a-f]{7,40}$/i;

// /api/version must never be answered from a browser, proxy or CDN cache.
const VERSION_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  Pragma: 'no-cache',
  Expires: '0',
};
const REVALIDATE = 'no-cache, must-revalidate';
const IMMUTABLE = 'public, max-age=31536000, immutable';
// Requests for files, as opposed to React Router routes. A missing one gets a
// 404, never the SPA page with a 200 (which a browser would try to run).
const FILE_REQUEST = /\.(?:m?js|css|map|json|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|txt|xml|webmanifest)$/i;

// ── Release numbers ──────────────────────────────────────────────────────────
// Render builds from a shallow clone on separate compute, without the
// persistent disk, so a build cannot know the previous release number. The
// number is assigned instead when a build is first started in production, from
// a small ledger on the persistent disk mapping buildId → version.
//
// - A new build gets the next patch in the major.minor line of
//   client/package.json (1.0.0 → 1.0.1, 1.0.2, ...).
// - A restart, or a rollback (which reuses the old artifact and buildId), gets
//   the number that build was first given.
// - Development and test runs pass no ledger and consume no numbers.
// Like the SQLite database beside it, the file has a single writer.
function releaseVersion(file, build, pinned) {
  const releases = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (!releases || typeof releases !== 'object' || Array.isArray(releases) ||
      !Object.values(releases).every(v => typeof v === 'string' && SEMVER.test(v))) {
    throw new Error(`Release file ${file} is not a map of build IDs to versions`);
  }
  if (Object.hasOwn(releases, build.buildId)) {
    const existing = releases[build.buildId];
    if (pinned && existing !== pinned) throw new Error('Conflicting version for this build');
    return existing;
  }

  const line = build.version.split('.').slice(0, 2).join('.') + '.';
  const patches = Object.values(releases).filter(v => v.startsWith(line)).map(v => Number(v.split('.')[2]));
  const version = pinned || line + (Math.max(Number(build.version.split('.')[2]), ...patches) + 1);
  if (!SEMVER.test(version) || !version.startsWith(line) || Object.values(releases).includes(version)) {
    throw new Error('Invalid or conflicting QMS release version');
  }
  releases[build.buildId] = version;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(releases, null, 2));
  fs.renameSync(file + '.tmp', file);
  return version;
}

// ── Build artifact ───────────────────────────────────────────────────────────
function readBuild(dir) {
  const build = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
  if (!SEMVER.test(build.version || '') || !/^[\w.-]{1,128}$/.test(build.buildId || '') ||
      !Number.isFinite(Date.parse(build.buildDate)) || (build.commit != null && !SHA.test(build.commit))) {
    throw new Error('client/dist/version.json is missing or malformed');
  }
  return build;
}

// Check that index.html, version.json and the assets come from one build.
function verifyBuild(dir) {
  const build = readBuild(dir);
  const template = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  if (!template.includes(`<meta name="qms-buildId" content="${build.buildId}">`) ||
      !template.includes(`<meta name="qms-version" content="${build.version}">`) ||
      !template.includes('src="/assets/')) {
    throw new Error('Client build metadata does not match index.html');
  }
  for (const [, asset] of template.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    fs.accessSync(path.join(dir, asset));
  }
  return { build, template };
}

// Only these fields are public: nothing from the environment or the ledger.
function publicBuild(build) {
  return { version: build.version, buildId: build.buildId, buildDate: build.buildDate, commit: build.commit || null };
}

// strict: throw if the release number cannot be assigned (packaging step).
// Otherwise a damaged or unwritable ledger is logged and the build's base
// version is served: the app must still start, and updates are detected by
// buildId, not by version.
function prepareRelease(dir, ledger, { strict = false, log = console } = {}) {
  const { build, template } = verifyBuild(dir);
  const base = build.version;
  if (ledger) {
    try {
      build.version = releaseVersion(ledger, build, build.released && base);
    } catch (err) {
      if (strict) throw err;
      log.error(`[Release] Could not assign a release number from ${ledger}: ${err.message}. Serving v${base}.`);
    }
  }
  const versionTag = version => `<meta name="qms-version" content="${version}">`;
  return { build: publicBuild(build), html: template.replace(versionTag(base), versionTag(build.version)) };
}

// Optional single packaging step for pipelines promoting identical dist files
// to independent environments. Run against a staged build before publishing.
function stampRelease(dir, ledger) {
  if (!ledger) throw new Error('Provide a persistent release file path');
  const { html, build } = prepareRelease(dir, ledger, { strict: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ ...build, released: true }));
}

// Load the client for serving, or null when there is no build to serve.
function loadClient(dir, ledger, options) {
  if (!fs.existsSync(path.join(dir, 'index.html'))) return null;
  return prepareRelease(dir, ledger, options);
}

// ── Express ──────────────────────────────────────────────────────────────────
// Public and lightweight: no auth, no database, one in-memory object.
function versionHandler(release) {
  return (req, res) => {
    res.set(VERSION_HEADERS);
    if (!release) return res.status(503).json({ error: 'Version information is unavailable' });
    res.json(release.build);
  };
}

// Register after the API routes: the catch-all must come last.
function mountClient(app, dir, release) {
  const express = require('express');
  // HTML and metadata come from one startup snapshot of one artifact.
  const entry = (req, res) => res.set('Cache-Control', REVALIDATE).type('html').send(release.html);
  // Tabs running builds from before /api/version poll this URL.
  app.get('/version.json', versionHandler(release));
  app.get(['/', '/index.html'], entry);
  app.use(express.static(dir, {
    index: false,
    setHeaders(res, file) {
      // Vite names bundled JS, CSS, images and fonts name-<hash>.ext.
      const hashed = path.dirname(file) === path.join(dir, 'assets') && /-[\w-]{8,}\.[^.]+$/.test(file);
      res.set('Cache-Control', hashed ? IMMUTABLE : REVALIDATE);
    },
  }));
  const missing = (req, res) => res.set('Cache-Control', 'no-store').status(404).type('text').send('Not found');
  app.use('/assets', missing);
  app.get(FILE_REQUEST, missing);
  app.get('*', entry);
}

if (require.main === module) {
  const dist = path.join(__dirname, '../client/dist');
  if (process.argv[2] === '--verify') {
    const { build } = verifyBuild(dist);
    console.log(`[Release] client/dist is consistent: base v${build.version}, build ${build.buildId}` +
      (build.commit ? `, commit ${build.commit}` : ''));
  } else {
    stampRelease(dist, process.argv[2]);
  }
}

module.exports = { VERSION_HEADERS, loadClient, mountClient, releaseVersion, stampRelease, verifyBuild, versionHandler };
