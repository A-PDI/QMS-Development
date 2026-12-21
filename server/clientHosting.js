'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Render mounts its disk only at runtime. Allocate on first production start,
// never during npm install, Vite builds, tests or process restarts. Like the
// app's SQLite deployment, this file has a single writer (one server instance).
function releaseVersion(file, build, pinned) {
  const releases = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (Object.hasOwn(releases, build.buildId)) {
    const existing = releases[build.buildId];
    if (pinned && existing !== pinned) throw new Error('Conflicting version for this build');
    return existing;
  }

  const line = build.version.split('.').slice(0, 2).join('.') + '.';
  const patches = Object.values(releases).filter(v => v.startsWith(line)).map(v => Number(v.split('.')[2]));
  const version = pinned || line + (Math.max(Number(build.version.split('.')[2]), ...patches) + 1);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !version.startsWith(line) || Object.values(releases).includes(version)) {
    throw new Error('Invalid or conflicting QMS release version');
  }
  releases[build.buildId] = version;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(releases, null, 2));
  fs.renameSync(file + '.tmp', file);
  return version;
}

function prepareRelease(dir, ledger) {
  const build = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
  const template = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const versionTag = version => `<meta name="qms-version" content="${version}">`;
  if (!/^\d+\.\d+\.\d+$/.test(build.version) || !Number.isFinite(Date.parse(build.buildDate)) ||
      !template.includes(`<meta name="qms-buildId" content="${build.buildId}">`) ||
      !template.includes(versionTag(build.version)) || !template.includes('src="/assets/')) {
    throw new Error('Client build metadata does not match index.html');
  }
  for (const [, asset] of template.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    fs.accessSync(path.join(dir, asset));
  }
  const base = build.version;
  if (ledger) build.version = releaseVersion(ledger, build, build.released && base);
  return { build, html: template.replace(versionTag(base), versionTag(build.version)) };
}

// Optional single packaging step for pipelines promoting identical dist files
// to independent environments. Run against a staged build before publishing.
function stampRelease(dir, ledger) {
  if (!ledger) throw new Error('Provide a persistent release file path');
  const { html, build } = prepareRelease(dir, ledger);
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ ...build, released: true }));
}

if (require.main === module) stampRelease(path.join(__dirname, '../client/dist'), process.argv[2]);

function mountClient(app, dir, ledger) {
  const express = require('express');
  // Keep HTML and metadata from one artifact together until the next restart.
  const { html, build } = prepareRelease(dir, ledger);
  const revalidate = 'no-cache, must-revalidate';
  const entry = (req, res) => res.set('Cache-Control', revalidate).type('html').send(html);
  app.get('/version.json', (req, res) => res.set('Cache-Control', 'no-store, max-age=0').json(build));
  app.get(['/', '/index.html'], entry);
  app.use(express.static(dir, {
    index: false,
    setHeaders(res, file) {
      const hashed = path.dirname(file) === path.join(dir, 'assets') && /-[\w-]{8,}\.[^.]+$/.test(file);
      res.set('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : revalidate);
    },
  }));
  app.use('/assets', (req, res) => res.set('Cache-Control', 'no-store').sendStatus(404));
  app.get('*', entry);
}

module.exports = { mountClient, releaseVersion, stampRelease };
