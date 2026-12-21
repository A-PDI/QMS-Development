'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { mountClient, releaseVersion, stampRelease } = require('../clientHosting');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qms-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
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

test('HTML, SPA routes, metadata and hashed resources have distinct cache policies', async t => {
  const dir = fixture(t);
  const dist = path.join(dir, 'dist');
  const ledger = path.join(dir, 'ledger.json');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  const write = (name, contents) => fs.writeFileSync(path.join(dist, name), contents);
  const build = { buildId: 'build-A', version: '1.0.0', buildDate: new Date().toISOString() };
  write('version.json', JSON.stringify(build));
  write('index.html', '<meta name="qms-version" content="1.0.0"><meta name="qms-buildId" content="build-A"><script src="/assets/test-12345678.js"></script>');
  assert.throws(() => mountClient(express(), dist, ledger));
  assert.equal(fs.existsSync(ledger), false);
  for (const ext of ['js', 'css', 'png']) write('assets/test-12345678.' + ext, 'ok');
  write('logo.png', 'ok');
  mountClient(express(), dist);
  assert.equal(fs.existsSync(ledger), false);
  const app = express();
  mountClient(app, dist, ledger);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const get = route => fetch('http://127.0.0.1:' + server.address().port + route);
  for (const route of ['/', '/index.html', '/login', '/inspections/42/edit?section=2']) {
    const response = await get(route);
    assert.equal(response.headers.get('cache-control'), 'no-cache, must-revalidate');
    assert.match(await response.text(), /content="1\.0\.1"/);
  }
  const metadata = await get('/version.json?t=1');
  assert.equal(metadata.headers.get('cache-control'), 'no-store, max-age=0');
  assert.deepEqual(await metadata.json(), { ...build, version: '1.0.1' });
  for (const ext of ['js', 'css', 'png']) {
    const asset = await get('/assets/test-12345678.' + ext);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  }
  assert.equal((await get('/logo.png')).headers.get('cache-control'), 'no-cache, must-revalidate');
  assert.equal((await get('/assets/gone.js')).status, 404);

  // A second host with no prior history must keep the pipeline's version.
  const pipeline = path.join(dir, 'pipeline.json');
  releaseVersion(pipeline, { ...build, buildId: 'prior' });
  stampRelease(dist, pipeline);
  stampRelease(dist, pipeline);
  const second = path.join(dir, 'second.json');
  mountClient(express(), dist, second);
  assert.equal(JSON.parse(fs.readFileSync(second))['build-A'], '1.0.2');
});
