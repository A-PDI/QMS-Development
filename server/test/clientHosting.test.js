'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { loadClient, mountClient, releaseVersion, stampRelease, verifyBuild, versionHandler } = require('../clientHosting');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qms-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDist(dir, build = { buildId: 'build-A', version: '1.0.0', buildDate: '2026-12-21T19:00:00Z', commit: 'a1b2c3d' }) {
  const dist = path.join(dir, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  const write = (name, contents) => fs.writeFileSync(path.join(dist, name), contents);
  write('version.json', JSON.stringify(build));
  write('index.html', `<meta name="qms-version" content="${build.version}"><meta name="qms-buildId" content="${build.buildId}"><script type="module" src="/assets/index-12345678.js"></script><link rel="stylesheet" href="/assets/index-12345678.css">`);
  for (const ext of ['js', 'css', 'png', 'woff2']) write('assets/index-12345678.' + ext, 'ok');
  write('pdi-logo.png', 'ok');
  return { dist, build, write };
}

// The same route order as server/index.js.
async function serve(t, dist, ledger) {
  const app = express();
  const release = loadClient(dist, ledger);
  app.get('/api/version', versionHandler(release));
  app.get('/api/inspections', (req, res) => res.json({ inspections: [] }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  mountClient(app, dist, release);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  return route => fetch('http://127.0.0.1:' + server.address().port + route, { redirect: 'manual' });
}

test('new releases increment, restarts and rollbacks reuse the original number', t => {
  const ledger = path.join(fixture(t), 'ledger.json');
  const allocate = (buildId, version = '1.0.0', pin) => releaseVersion(ledger, { buildId, version }, pin);
  assert.equal(allocate('a'), '1.0.1');
  assert.equal(allocate('b'), '1.0.2');
  assert.equal(allocate('b'), '1.0.2');
  assert.equal(allocate('a'), '1.0.1');
  assert.equal(allocate('c'), '1.0.3');
  assert.equal(allocate('d', '1.1.0'), '1.1.1');
  assert.equal(allocate('e', '2.0.0', '2.0.7'), '2.0.7');
  assert.equal(allocate('f', '2.0.0'), '2.0.8');
  assert.throws(() => allocate('g', '2.0.0', '2.0.7'));
});

test('/api/version is public, uncacheable and exposes only the build fields', async t => {
  const dir = fixture(t);
  const { dist, build } = makeDist(dir);
  const get = await serve(t, dist, path.join(dir, 'ledger.json'));
  for (const route of ['/api/version', '/api/version?t=123', '/version.json?t=1']) {
    const res = await get(route);
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
    assert.equal(res.headers.get('pragma'), 'no-cache');
    assert.equal(res.headers.get('expires'), '0');
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await res.json(), { ...build, version: '1.0.1' });
  }
});

test('without a client build, /api/version reports unavailable instead of guessing', async t => {
  const res = await new Promise((resolve, reject) => {
    const app = express();
    app.get('/api/version', versionHandler(null));
    const server = app.listen(0, '127.0.0.1', async () => {
      try { resolve(await fetch('http://127.0.0.1:' + server.address().port + '/api/version')); }
      catch (err) { reject(err); } finally { server.close(); }
    });
  });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
});

test('HTML, SPA routes and hashed resources have distinct cache policies', async t => {
  const dir = fixture(t);
  const { dist } = makeDist(dir);
  const get = await serve(t, dist, path.join(dir, 'ledger.json'));
  for (const route of ['/', '/index.html', '/login', '/inspections/42/edit?section=2', '/ncrs/new']) {
    const response = await get(route);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('cache-control'), 'no-cache, must-revalidate', route);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.ok(response.headers.get('etag'), 'HTML carries an ETag for cheap revalidation');
    assert.match(await response.text(), /content="1\.0\.1"/);
  }
  // A browser revalidation. (fetch() adds Cache-Control: no-cache to
  // conditional requests, which correctly disables the 304.)
  const login = await get('/login');
  const status = await new Promise((resolve, reject) => {
    http.get(login.url, { headers: { 'If-None-Match': login.headers.get('etag') } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 304);
  for (const ext of ['js', 'css', 'png', 'woff2']) {
    const asset = await get('/assets/index-12345678.' + ext);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  }
  assert.equal((await get('/pdi-logo.png')).headers.get('cache-control'), 'no-cache, must-revalidate');
});

test('missing files and unknown API paths are errors, not the SPA page', async t => {
  const dir = fixture(t);
  const { dist } = makeDist(dir);
  const get = await serve(t, dist, path.join(dir, 'ledger.json'));
  for (const route of ['/assets/index-gone1234.js', '/assets/index-gone1234.css', '/assets/x', '/old-chunk.js', '/missing-logo.png', '/favicon.ico']) {
    const res = await get(route);
    assert.equal(res.status, 404, route);
    assert.equal(res.headers.get('cache-control'), 'no-store', route);
    assert.doesNotMatch(await res.text(), /qms-buildId/);
  }
  const api = await get('/api/no-such-route');
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'Not found' });
  assert.deepEqual(await (await get('/api/inspections')).json(), { inspections: [] });
});

test('a damaged or unwritable ledger never stops the app from starting', async t => {
  const dir = fixture(t);
  const { dist } = makeDist(dir);
  const errors = [];
  const log = { error: msg => errors.push(msg) };
  const corrupt = path.join(dir, 'corrupt.json');
  fs.writeFileSync(corrupt, '{ not json');
  assert.equal(loadClient(dist, corrupt, { log }).build.version, '1.0.0');
  assert.equal(fs.readFileSync(corrupt, 'utf8'), '{ not json', 'the damaged file is left for inspection');
  const wrongShape = path.join(dir, 'array.json');
  fs.writeFileSync(wrongShape, '[1,2]');
  assert.equal(loadClient(dist, wrongShape, { log }).build.version, '1.0.0');
  const unwritable = path.join(dist, 'pdi-logo.png', 'ledger.json'); // its parent is a file
  assert.equal(loadClient(dist, unwritable, { log }).build.version, '1.0.0');
  assert.equal(errors.length, 3);
  // The packaging step stays strict.
  assert.throws(() => stampRelease(dist, corrupt));
});

test('development runs never consume release numbers', t => {
  const dir = fixture(t);
  const { dist } = makeDist(dir);
  assert.equal(loadClient(dist, null).build.version, '1.0.0');
  assert.equal(loadClient(path.join(dir, 'nothing-here'), null), null);
});

test('a dist whose HTML, metadata or assets disagree is rejected', t => {
  const dir = fixture(t);
  const { dist, write } = makeDist(dir);
  assert.doesNotThrow(() => verifyBuild(dist));
  fs.rmSync(path.join(dist, 'assets', 'index-12345678.css'));
  assert.throws(() => verifyBuild(dist));
  write('assets/index-12345678.css', 'ok');
  write('version.json', JSON.stringify({ buildId: 'build-B', version: '1.0.0', buildDate: '2026-12-21T19:00:00Z' }));
  assert.throws(() => verifyBuild(dist), /does not match/);
  write('version.json', JSON.stringify({ buildId: 'build-A', version: '1.0.0', buildDate: '2026-12-21T19:00:00Z', commit: 'nope' }));
  assert.throws(() => verifyBuild(dist), /malformed/);
});

test('a pipeline-stamped release keeps its number on every host', t => {
  const dir = fixture(t);
  const { dist, build } = makeDist(dir);
  const pipeline = path.join(dir, 'pipeline.json');
  releaseVersion(pipeline, { ...build, buildId: 'prior' });
  stampRelease(dist, pipeline);
  stampRelease(dist, pipeline);
  const second = path.join(dir, 'second.json');
  const release = loadClient(dist, second);
  assert.equal(JSON.parse(fs.readFileSync(second))['build-A'], '1.0.2');
  assert.deepEqual(release.build, { ...build, version: '1.0.2' });
});
