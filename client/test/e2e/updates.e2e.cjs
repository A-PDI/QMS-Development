#!/usr/bin/env node
// End-to-end test of application versioning and browser updates.
//
// Builds two real production artifacts (A and B), runs the real Express server,
// and swaps builds under open browser tabs exactly as a deployment does
// (A → B → rollback to A). Needs Playwright with Chromium:
//
//   node client/test/e2e/updates.e2e.cjs            (from the repository root)
//   E2E_SCREENSHOTS=/some/dir node client/test/e2e/updates.e2e.cjs
//
// It overwrites client/dist (build output) and uses a throwaway database,
// upload folder and release ledger in a temporary directory.
'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is required: npm install --no-save playwright && npx playwright install chromium');
  process.exit(2);
}

const root = path.resolve(__dirname, '../../..');
const clientDir = path.join(root, 'client');
const serverDir = path.join(root, 'server');
const dist = path.join(clientDir, 'dist');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qms-e2e-'));
const shots = process.env.E2E_SCREENSHOTS || path.join(work, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const PORT = Number(process.env.E2E_PORT || 3101);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = { email: 'admin@pdi.com', password: 'e2e-admin-password' };
const env = {
  ...process.env,
  NODE_ENV: 'development', PORT: String(PORT), CLIENT_URL: BASE, DB_ADAPTER: 'sqlite',
  JWT_SECRET: 'e2e-' + 'x'.repeat(40), ADMIN_PASSWORD: ADMIN.password,
  SQLITE_PATH: path.join(work, 'inspection.db'), UPLOAD_DIR: path.join(work, 'uploads'),
  QMS_RELEASE_FILE: path.join(work, 'releases.json'),
};

const results = [];
async function scenario(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err });
    console.log(`  ✗ ${name}\n      ${String(err.stack || err).split('\n').slice(0, 4).join('\n      ')}`);
  }
}

// ── Builds and server ────────────────────────────────────────────────────────
function build(name) {
  const out = path.join(work, 'build-' + name);
  execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: clientDir, stdio: 'inherit' });
  return { out, info: JSON.parse(fs.readFileSync(path.join(out, 'version.json'), 'utf8')), html: fs.readFileSync(path.join(out, 'index.html'), 'utf8') };
}
function activate(artifact) {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.cpSync(artifact.out, dist, { recursive: true });
}
let serverProcess;
async function startServer() {
  serverProcess = spawn(process.execPath, ['--experimental-sqlite', 'index.js'], { cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  serverProcess.stdout.on('data', d => { if (process.env.E2E_VERBOSE) process.stdout.write('[server] ' + d); });
  serverProcess.stderr.on('data', d => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(BASE + '/api/version');
      if (res.ok) return res.json();
    } catch { /* starting */ }
    await sleep(100);
  }
  throw new Error('server did not start');
}
async function stopServer() {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  const exited = new Promise(resolve => serverProcess.once('exit', resolve));
  serverProcess.kill('SIGTERM');
  await exited;
}
// A deployment: the old instance stops, the new artifact starts.
async function deploy(artifact) {
  await stopServer();
  activate(artifact);
  return startServer();
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ── Page helpers ─────────────────────────────────────────────────────────────
const badge = page => page.locator('[data-version-badge]');
const notice = page => page.locator('section[role=status]');
const running = page => page.evaluate(() => document.querySelector('meta[name=qms-buildId]')?.content);
const fire = (page, name, target = 'window') => page.evaluate(([n, t]) => (t === 'document' ? document : window).dispatchEvent(new Event(n)), [name, target]);
async function login(page) {
  await page.goto(BASE + '/login');
  await page.locator('input[type=email]').fill(ADMIN.email);
  await page.locator('input[type=password]').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(BASE + '/');
}
// Page loads requested by the main frame. (framenavigated also fires for
// history.pushState, and a page that reloads early never fires load.)
function countNavigations(page) {
  const counter = { count: 0 };
  page.on('request', req => { if (req.isNavigationRequest() && req.frame() === page.mainFrame()) counter.count++; });
  return counter;
}
function versionRequests(page) {
  const urls = [];
  page.on('request', req => { if (/\/api\/version|\/version\.json/.test(req.url())) urls.push(req.url()); });
  return urls;
}

(async () => {
  console.log(`Work directory: ${work}\nScreenshots:    ${shots}\n`);
  console.log('Building release A and release B…');
  const A = build('A');
  const B = build('B');
  assert.notEqual(A.info.buildId, B.info.buildId);

  // The first start bootstraps the bundled sample database; give its admin a
  // known password in this throwaway copy.
  execFileSync(process.execPath, ['--experimental-sqlite', '-e', `
    const db = require('./db/adapter');
    const hash = require('bcryptjs').hashSync(process.env.ADMIN_PASSWORD, 10);
    if (!db.get('SELECT id FROM users WHERE email = ?', ['${ADMIN.email}'])) require('./db/seed');
    db.run('UPDATE users SET password_hash = ?, active = 1 WHERE email = ?', [hash, '${ADMIN.email}']);
  `], { cwd: serverDir, env, stdio: 'ignore' });
  const deployedA = await deploy(A);
  const browser = await chromium.launch();
  // Screenshots are for people: render at 2x.
  const stamp = { reducedMotion: 'reduce', deviceScaleFactor: 2 };

  try {
    console.log('\nRelease A is live');
    await scenario('new production release gets the next version automatically (A → v1.0.1)', async () => {
      assert.equal(deployedA.version, '1.0.1');
      assert.equal(deployedA.buildId, A.info.buildId);
      assert.match(deployedA.commit || '', /^[0-9a-f]{7}$/);
    });

    // Logged-out tab left open on the sign-in screen.
    const outCtx = await browser.newContext(stamp);
    const out = await outCtx.newPage();
    await out.goto(BASE + '/login');
    await scenario('version is shown on the sign-in screen, with details on hover', async () => {
      await badge(out).waitFor();
      assert.equal(await badge(out).textContent(), 'v1.0.1');
      await badge(out).hover();
      const details = out.locator('#build-info');
      await details.waitFor();
      const text = await details.textContent();
      assert.match(text, /Application version\s*v1\.0\.1/);
      assert.match(text, new RegExp(`Commit\\s*${deployedA.commit}`));
      assert.match(text, /Build date\s*\w{3} \d+, \d{4}/);
      await out.screenshot({ path: path.join(shots, '01-login-version-details.png') });
      await out.mouse.move(10, 10);
    });

    // Signed-in tabs. The fake clock lets five and fifteen minutes pass.
    const inCtx = await browser.newContext(stamp);
    await inCtx.clock.install();
    const dash = await inCtx.newPage();
    await login(dash);
    const editor = await inCtx.newPage();
    await editor.goto(BASE + '/ncrs/new');
    const description = editor.locator('textarea[placeholder^="Describe the non-conformance"]');
    await description.fill('Unsaved defect description typed before the deployment');
    const listTab = await inCtx.newPage();
    await listTab.goto(BASE + '/ncrs?search=bracket');
    await scenario('version and build details on authenticated screens', async () => {
      assert.equal(await badge(dash).textContent(), 'v1.0.1');
      await badge(dash).click();
      await dash.locator('#build-info').waitFor();
      await dash.screenshot({ path: path.join(shots, '02-dashboard-version-details.png') });
      await dash.keyboard.press('Escape');
    });
    await scenario('mobile layout keeps the version badge clear of the page', async () => {
      const phone = await browser.newContext({ ...stamp, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await inCtx.storageState() });
      const p = await phone.newPage();
      await p.goto(BASE + '/');
      await badge(p).waitFor();
      const box = await badge(p).boundingBox();
      assert.ok(box.x + box.width <= 390 && box.y + box.height <= 844, 'badge is on screen');
      assert.ok(box.height <= 22, 'badge is small');
      await p.screenshot({ path: path.join(shots, '03-mobile-version.png') });
      await phone.close();
    });

    // A second sign-in screen where the user is mid-way through typing.
    const typingCtx = await browser.newContext(stamp);
    const typing = await typingCtx.newPage();
    await typing.goto(BASE + '/login');
    await typing.locator('input[type=email]').fill(ADMIN.email);
    await typing.locator('input[type=password]').fill(ADMIN.password);

    const outNav = countNavigations(out);
    console.log('\nDeploying release B');
    const deployedB = await deploy(B);
    await scenario('next release increments the patch (B → v1.0.2)', async () => {
      assert.equal(deployedB.version, '1.0.2');
      assert.equal(deployedB.buildId, B.info.buildId);
    });

    await scenario('logged-out tab updates itself before sign-in', async () => {
      await fire(out, 'online');
      await out.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, B.info.buildId, { timeout: 15000 });
      await badge(out).waitFor();
      assert.equal(await badge(out).textContent(), 'v1.0.2');
      assert.equal(outNav.count, 1, 'exactly one reload');
    });

    await scenario('typed credentials are never reloaded away; Sign In updates first and keeps the email', async () => {
      const nav = countNavigations(typing);
      await fire(typing, 'online');
      await sleep(2000);
      assert.equal(nav.count, 0, 'no background reload while typing');
      assert.equal(await running(typing), A.info.buildId);
      await typing.getByRole('button', { name: 'Sign In' }).click();
      await typing.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, B.info.buildId, { timeout: 15000 });
      await typing.getByText('The application was updated to v1.0.2').waitFor();
      assert.equal(await typing.locator('input[type=email]').inputValue(), ADMIN.email);
      assert.equal(await typing.locator('input[type=password]').inputValue(), '', 'the password is never stored');
      assert.equal(nav.count, 1);
      await typing.screenshot({ path: path.join(shots, '09-login-after-update.png') });
      await typing.locator('input[type=password]').fill(ADMIN.password);
      await typing.getByRole('button', { name: 'Sign In' }).click();
      await typing.waitForURL(BASE + '/');
      await typingCtx.close();
    });

    await scenario('the displayed version is the build each tab runs, even when newer is deployed', async () => {
      assert.equal(await badge(dash).textContent(), 'v1.0.1');
      assert.equal(await running(dash), A.info.buildId);
    });

    await scenario('signed-in user is notified within five minutes', async () => {
      await inCtx.clock.fastForward('05:01');
      await notice(dash).getByText('Application Update Available').waitFor({ timeout: 15000 });
      const text = await notice(dash).textContent();
      assert.match(text, /Current version: v1\.0\.1/);
      assert.match(text, /Available version: v1\.0\.2/);
      assert.equal(await running(dash), A.info.buildId, 'never reloaded without consent');
      await dash.screenshot({ path: path.join(shots, '04-update-notification.png') });
    });

    await scenario('other open tabs learn about the update too', async () => {
      await notice(editor).getByText('Application Update Available').waitFor({ timeout: 15000 });
      await notice(listTab).getByText('Application Update Available').waitFor({ timeout: 15000 });
    });

    await scenario('Remind Me Later hides the notice in every tab and returns after 15 minutes', async () => {
      await notice(dash).getByRole('button', { name: 'Remind Me Later' }).click();
      await notice(dash).waitFor({ state: 'detached' });
      await notice(listTab).waitFor({ state: 'detached', timeout: 5000 });
      await inCtx.clock.fastForward('10:00');
      await fire(dash, 'online');
      await sleep(1500);
      assert.equal(await notice(dash).count(), 0, 'still snoozed after 10 minutes');
      await inCtx.clock.fastForward('05:30');
      await notice(dash).getByText('Application Update Available').waitFor({ timeout: 15000 });
    });

    await scenario('Update Now with an incomplete NCR asks first and keeps the work', async () => {
      await notice(editor).getByRole('button', { name: 'Update Now' }).click();
      const dialog = editor.getByRole('dialog', { name: 'Unsaved Changes' });
      await dialog.waitFor();
      await editor.screenshot({ path: path.join(shots, '05-unsaved-changes.png') });
      await dialog.getByRole('button', { name: 'Return to Work' }).click();
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await description.inputValue(), 'Unsaved defect description typed before the deployment');
      assert.equal(await running(editor), A.info.buildId);
    });

    await scenario('an update waits for a save in progress, then loads the new build', async () => {
      // Hold the NCR save on the wire for a few seconds.
      let released = false;
      await editor.route('**/api/ncrs', async route => {
        if (route.request().method() !== 'POST') return route.continue();
        await sleep(4000);
        released = true;
        await route.continue();
      });
      await editor.locator('button[title=Save]').click();
      await notice(editor).getByRole('button', { name: 'Update Now' }).click();
      await editor.getByRole('dialog', { name: 'Unsaved Changes' }).getByRole('button', { name: 'Discard Changes and Update' }).click();
      await notice(editor).getByText('Finishing your work').waitFor({ timeout: 3000 });
      await editor.screenshot({ path: path.join(shots, '06-waiting-for-save.png') });
      assert.equal(released, false);
      await editor.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, B.info.buildId, { timeout: 20000 });
      assert.equal(released, true, 'reload happened only after the save went through');
      const token = await editor.evaluate(() => localStorage.getItem('pdi_token'));
      const { ncrs } = await (await fetch(BASE + '/api/ncrs', { headers: { Authorization: 'Bearer ' + token } })).json();
      assert.ok(ncrs.some(n => n.description_of_defect === 'Unsaved defect description typed before the deployment'), 'the NCR was saved');
    });

    await scenario('Update Now on a clean tab keeps the route, query and session', async () => {
      await notice(listTab).getByText('Application Update Available').waitFor({ timeout: 15000 });
      await notice(listTab).getByRole('button', { name: 'Update Now' }).click();
      await listTab.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, B.info.buildId, { timeout: 15000 });
      assert.equal(listTab.url(), BASE + '/ncrs?search=bracket');
      await notice(listTab).getByText('Application Updated').waitFor();
      assert.equal(await badge(listTab).textContent(), 'v1.0.2');
      await listTab.screenshot({ path: path.join(shots, '07-updated.png') });
    });

    await scenario('opening a bookmark or restored session loads the latest build', async () => {
      const restored = await browser.newContext({ ...stamp, storageState: await inCtx.storageState() });
      const p = await restored.newPage();
      const urls = versionRequests(p);
      await p.goto(BASE + '/ncrs/new');
      await badge(p).waitFor();
      assert.equal(await running(p), B.info.buildId);
      await p.waitForTimeout(500);
      assert.ok(urls.some(u => u.includes('/api/version')), 'checked on load');
      await restored.close();
    });

    console.log('\nRolling back to release A');
    const rolledBack = await deploy(A);
    await scenario('a rollback keeps the original version number (v1.0.1)', async () => {
      assert.deepEqual(rolledBack, deployedA);
    });
    await scenario('tabs on the newer build detect the rollback', async () => {
      await fire(listTab, 'online');
      await notice(listTab).getByText('Application Update Available').waitFor({ timeout: 15000 });
      assert.match(await notice(listTab).textContent(), /Available version: v1\.0\.1/);
    });
    await scenario('no update available: no notice and no reload', async () => {
      // dash still runs A, which is what is deployed again.
      const nav = countNavigations(dash);
      await fire(dash, 'online');
      await sleep(1500);
      assert.equal(await notice(dash).count(), 0);
      assert.equal(nav.count, 0);
    });

    await scenario('a missing JavaScript chunk on the sign-in screen recovers automatically', async () => {
      // out runs B; A is deployed, so B's files are gone from the server.
      const nav = countNavigations(out);
      await out.evaluate(() => { import('/assets/lazy-page-Gone1234.js') });
      await out.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, A.info.buildId, { timeout: 15000 });
      assert.equal(nav.count, 1);
    });

    await scenario('a missing chunk while signed in prompts instead of reloading', async () => {
      // listTab runs B and holds a notice already; dismiss it by snoozing, then
      // a missing chunk must bring it back without a reload.
      await notice(listTab).getByRole('button', { name: 'Remind Me Later' }).click();
      const nav = countNavigations(listTab);
      await listTab.evaluate(() => { import('/assets/lazy-page-Gone5678.js') });
      await notice(listTab).getByText('Application Update Available').waitFor({ timeout: 15000 });
      assert.equal(nav.count, 0, 'not reloaded');
      assert.equal(await listTab.evaluate(() => document.body.innerText.length > 50), true, 'page still rendered');
    });

    await scenario('stale HTML whose entry bundle is gone reloads once and recovers', async () => {
      const ctx = await browser.newContext(stamp);
      const p = await ctx.newPage();
      let served = false;
      await p.route(BASE + '/login', route => {
        if (served || !route.request().isNavigationRequest()) return route.continue();
        served = true;
        route.fulfill({ status: 200, contentType: 'text/html', body: B.html });
      });
      const nav = countNavigations(p);
      await p.goto(BASE + '/login');
      await p.waitForFunction(id => document.querySelector('meta[name=qms-buildId]')?.content === id, A.info.buildId, { timeout: 15000 });
      await badge(p).waitFor();
      assert.equal(nav.count, 2);
      await ctx.close();
    });

    await scenario('the version endpoint being unavailable does not stop sign-in', async () => {
      const ctx = await browser.newContext(stamp);
      const p = await ctx.newPage();
      await p.route(/\/(api\/version|version\.json)/, route => route.abort());
      const started = Date.now();
      await login(p);
      assert.ok(Date.now() - started < 15000);
      await fire(p, 'online');
      await sleep(500);
      assert.equal(await notice(p).count(), 0);
      await ctx.close();
    });

    await scenario('offline and back online: stays stable, then checks again', async () => {
      const urls = versionRequests(dash);
      await inCtx.setOffline(true);
      await fire(dash, 'focus');
      await inCtx.clock.fastForward('05:01');
      await sleep(500);
      assert.equal(await notice(dash).count(), 0);
      assert.ok(await dash.getByRole('navigation').count() > 0 || await dash.locator('aside').count() > 0, 'still rendered');
      const before = urls.length;
      await inCtx.setOffline(false);
      await dash.waitForFunction(() => navigator.onLine);
      await fire(dash, 'online');
      for (let i = 0; i < 30 && urls.length === before; i++) await sleep(100);
      assert.ok(urls.length > before, 'checked after reconnecting');
    });

    await scenario('a half-finished deployment (page or assets not served yet) is not announced', async () => {
      // /api/version reports a build whose page the server does not serve yet.
      const ctx = await browser.newContext(stamp);
      const p = await ctx.newPage();
      await p.route(/\/api\/version/, route => route.fulfill({ json: { ...B.info, version: '1.0.9' }, headers: { 'cache-control': 'no-store' } }));
      const nav = countNavigations(p);
      await p.goto(BASE + '/login');
      await badge(p).waitFor();
      await fire(p, 'online');
      await sleep(3000);
      assert.equal(nav.count, 1, 'no reload');
      assert.equal(await notice(p).count(), 0, 'no notice');
      await ctx.close();
    });

    await scenario('a reload that does not bring up the new build stops with a Retry, never a loop', async () => {
      // Everything a check verifies says build B is ready, but navigations keep
      // getting build A (e.g. a proxy serving stale HTML).
      const ctx = await browser.newContext(stamp);
      const p = await ctx.newPage();
      await p.route(/\/api\/version/, route => route.fulfill({ json: { ...B.info, version: '1.0.2' } }));
      await p.route(BASE + '/login', route => route.request().isNavigationRequest()
        ? route.continue()
        : route.fulfill({ contentType: 'text/html', body: B.html.replace(/content="1\.0\.0"/, 'content="1.0.2"') }));
      await p.route(/\/assets\/index-[^/]+\.(js|css)$/, route => {
        if (route.request().method() !== 'HEAD') return route.continue();
        route.fulfill({ status: 200, contentType: route.request().url().endsWith('.js') ? 'text/javascript' : 'text/css', body: '' });
      });
      const nav = countNavigations(p);
      await p.goto(BASE + '/login');
      await notice(p).getByText('Update Unsuccessful').waitFor({ timeout: 20000 });
      await sleep(3000);
      assert.equal(nav.count, 2, 'one automatic reload, then stop');
      await p.screenshot({ path: path.join(shots, '08-update-failed.png') });
      await notice(p).getByRole('button', { name: 'Retry' }).waitFor();
      await ctx.close();
    });

    await scenario('back-forward cache restore re-checks the version', async () => {
      const ctx = await browser.newContext(stamp);
      const p = await ctx.newPage();
      await p.goto(BASE + '/login');
      await badge(p).waitFor();
      await p.goto(BASE + '/version.json');
      const urls = versionRequests(p);
      await p.goBack();
      await badge(p).waitFor();
      const persisted = await p.evaluate(() => performance.getEntriesByType('navigation')[0]?.type);
      for (let i = 0; i < 30 && !urls.length; i++) await sleep(100);
      assert.ok(urls.length > 0, `checked after returning (navigation type: ${persisted})`);
      await ctx.close();
    });

    await outCtx.close();
    await inCtx.close();
  } finally {
    await browser.close();
    await stopServer();
  }

  await scenario('the Vite development server never polls for updates', async () => {
    const vite = spawn('npx', ['vite', '--port', '5199', '--strictPort', '--host', '127.0.0.1'], { cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      for (let i = 0; i < 100; i++) {
        try { if ((await fetch('http://127.0.0.1:5199/login')).ok) break; } catch { /* starting */ }
        await sleep(200);
      }
      const devBrowser = await chromium.launch();
      const p = await devBrowser.newPage();
      const urls = versionRequests(p);
      await p.goto('http://127.0.0.1:5199/login');
      await badge(p).waitFor({ timeout: 30000 });
      await fire(p, 'online');
      await fire(p, 'focus');
      await sleep(1500);
      assert.deepEqual(urls, []);
      await devBrowser.close();
    } finally {
      vite.kill('SIGTERM');
    }
  });

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
  process.exit(failed.length ? 1 : 0);
})().catch(async err => {
  console.error(err);
  await stopServer();
  process.exit(1);
});
