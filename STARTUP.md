# PDI Inspection Management System — Setup & Deployment Guide

---

## Prerequisites

- **Node.js 22.5.0 or later** (required for built-in SQLite)
- **npm 10+**
- A **Microsoft 365 / Azure account** with permission to register Entra ID apps

---

## Part 1: Azure App Registration (one-time setup)

Authentication uses Microsoft Entra ID (formerly Azure AD). Employees sign in with their existing M365 accounts — no passwords are stored in the app.

1. Go to [portal.azure.com](https://portal.azure.com) and sign in as an admin
2. Search for **Microsoft Entra ID** → **App registrations** → **+ New registration**
3. Fill in:
   - **Name:** `PDI Inspection App`
   - **Supported account types:** *Accounts in this organizational directory only (Single tenant)*
   - **Redirect URI:** Select **Single-page application (SPA)**, enter the app URL
     - Development: `http://localhost:5173`
     - Production: `https://inspection.yourcompany.com`
4. Click **Register**
5. On the Overview page, note the:
   - **Application (client) ID**
   - **Directory (tenant) ID**
6. Go to **Authentication** → under *Implicit grant and hybrid flows*, check **ID tokens**
7. Go to **API permissions** → confirm `User.Read` (Microsoft Graph) is listed

---

## Part 2: Local Development

### 1. Install dependencies

```bash
cd server && npm install
cd ../client && npm install
```

### 2. Configure environment

**Server (`server/.env`):**
```env
NODE_ENV=development
PORT=3001
CLIENT_URL=http://localhost:5173
JWT_SECRET=any-long-random-string-for-dev
ENTRA_TENANT_ID=your-tenant-id
ENTRA_CLIENT_ID=your-client-id
DB_ADAPTER=sqlite
SQLITE_PATH=./data/inspection.db
UPLOAD_DIR=./uploads
MAX_FILE_SIZE_MB=25
```

**Client (`client/.env`):**
```env
VITE_ENTRA_TENANT_ID=your-tenant-id
VITE_ENTRA_CLIENT_ID=your-client-id
```

### 3. Seed the database (first time only)

```bash
cd server
npm run seed
```

This creates the 6 inspection templates. User accounts are created automatically on first sign-in via Microsoft.

### 4. Run

Open two terminals:

```bash
# Terminal 1 — Backend (http://localhost:3001)
cd server && npm run dev

# Terminal 2 — Frontend (http://localhost:5173)
cd client && npm run dev
```

Navigate to `http://localhost:5173` and click **Sign in with Microsoft**.

---

## Part 3: Windows Server Production Deployment

### 1. Install Node.js 22 on the server

Download from [nodejs.org](https://nodejs.org) and install.

### 2. Install PM2 (process manager)

```powershell
npm install -g pm2
```

### 3. Copy the application files

Copy the entire `InspectionApp` folder to the server (e.g. `C:\PDIApp\`).

### 4. Install dependencies

```powershell
cd C:\PDIApp\server
npm install --omit=dev

cd C:\PDIApp\client
npm install
```

### 5. Configure environment

Create `C:\PDIApp\server\.env` from `server/.env.production.example`. Key values:

- `NODE_ENV=production`
- `JWT_SECRET` — generate a strong random string:
  ```powershell
  [Convert]::ToBase64String((1..48 | % { Get-Random -Maximum 256 }))
  ```
- `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID` — from your Azure app registration
- `CLIENT_URL` — the public URL (e.g. `https://inspection.yourcompany.com`)
- `SQLITE_PATH=C:\PDIApp\data\inspection.db`
- `UPLOAD_DIR=C:\PDIApp\uploads`

Create the required directories:
```powershell
mkdir C:\PDIApp\data
mkdir C:\PDIApp\uploads
mkdir C:\PDIApp\logs
```

### 6. Seed the database (first time only)

```powershell
cd C:\PDIApp\server
node --experimental-sqlite db/seed.js
```

### 7. Build the frontend

The Entra client credentials are baked into the build at build time. Create `C:\PDIApp\client\.env`:

```env
VITE_ENTRA_TENANT_ID=your-tenant-id
VITE_ENTRA_CLIENT_ID=your-client-id
```

Then build:

```powershell
cd C:\PDIApp\client
npm run build
```

The built files land in `C:\PDIApp\client\dist\`. Express serves them automatically.

### 8. Start with PM2

```powershell
cd C:\PDIApp
pm2 start ecosystem.config.cjs --env production
pm2 save
pm2 startup
```

### 8a. Install pm2-logrotate (prevents logs/ from growing forever)

```powershell
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 14
pm2 set pm2-logrotate:compress true
```

### 8b. If running behind IIS / ARR (or any reverse proxy)

Set `TRUST_PROXY=1` in `server/.env` so the built-in rate limiter sees the real
client IP rather than the proxy's loopback address. Use a higher number if
there are multiple proxy hops in front of Node.

### 9. (Optional) Expose via IIS reverse proxy

If you have IIS on port 80/443, install **IIS URL Rewrite** and **Application Request Routing (ARR)**, then add a `web.config` to your IIS site:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
        <rule name="ReverseProxyToNode" stopProcessing="true">
          <match url="(.*)" />
          <action type="Rewrite" url="http://localhost:3001/{R:1}" />
        </rule>
      </rules>
    </rewrite>
  </system.webServer>
</configuration>
```

Enable proxy in ARR: IIS Manager → server node → Application Request Routing → Proxy → Enable Proxy.

---

## User Roles

| Role         | Capabilities |
|--------------|-------------|
| `inspector`  | Create and fill inspections |
| `qc_manager` | Inspect + approve/reject submitted inspections |
| `admin`      | Full access including user management |

Users are auto-provisioned with the `inspector` role on first sign-in. An admin can change roles in the **Admin** panel.

---

## Inspection Forms

| Form No.     | Component             |
|--------------|-----------------------|
| PDI-IQI-001  | Piston                |
| PDI-IQI-002  | Cylinder Liner        |
| PDI-IQI-003  | Piston Pin            |
| PDI-IQI-004  | Piston Ring           |
| PDI-IQI-005  | Cylinder Head Visual  |
| PDI-IQI-006  | Cylinder Head Dim.    |

---

## PM2 Quick Reference

```powershell
pm2 status                   # view running processes
pm2 logs pdi-inspection      # tail logs
pm2 restart pdi-inspection   # restart after .env change
pm2 reload pdi-inspection    # zero-downtime reload
```

---

## Operational checklist (after first prod deploy)

- `server/.env` is NOT checked into git (already in `.gitignore`).
- `JWT_SECRET` is >= 32 chars and unique to this deployment.
- `ADMIN_PASSWORD` is set (>= 12 chars) before running `npm run seed` in production — the seed script will now refuse to create a default-password admin when `NODE_ENV=production`.
- `pm2-logrotate` is installed (step 8a).
- `TRUST_PROXY=1` is set in `server/.env` if running behind IIS / ARR / Cloudflare.
- Back up the SQLite DB and the uploads folder on a schedule:
  - DB: copy `data\inspection.db` when the process is idle, or use SQLite's `.backup` command. WAL mode allows online backup.
  - Uploads: any file-copy tool (robocopy, Veeam, etc.) pointed at `C:\PDIApp\uploads`.

---

## Appendix: Temporary public URL for a stakeholder demo

If you need to give a stakeholder access to the locally-running app for a review
without setting up the Windows Server production deploy yet, the simplest
options are, from easiest to most involved:

### Option A — Cloudflare Tunnel (recommended, free, stable URL)

Runs on the same machine as the dev server; no port forwarding, no firewall
changes, no VPS. Gives you a URL like `https://pdi-demo.example.com`.

1. Install `cloudflared` from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
2. `cloudflared tunnel login` → authenticates against a free Cloudflare account.
3. `cloudflared tunnel create pdi-demo` → creates a tunnel.
4. Create a `config.yml` with an ingress rule pointing `http://localhost:3001` (Express) or `http://localhost:5173` (Vite dev).
5. `cloudflared tunnel run pdi-demo`.
6. Add the tunnel hostname as an **additional** Redirect URI in the Azure app registration (Authentication → Single-page application → Add URI). Entra sign-in will work alongside the existing localhost URI.
7. Set `CLIENT_URL` in `server/.env` to the tunnel hostname, or leave dev mode where CORS is already wide open to localhost.

Pros: stable URL, HTTPS out of the box, survives laptop sleep via `cloudflared service install`. Cons: requires a free Cloudflare account.

### Option B — ngrok (simplest, session-scoped URL)

One command, but on the free tier the URL changes each session.

```
ngrok http 3001
```

Then add that URL as an Entra Redirect URI just like option A. Build the client
(`npm run build`) so Express serves it on `:3001`, otherwise you need two
tunnels (one for Vite, one for Express).

Good for a one-shot demo meeting. Not good for anything asynchronous.

### Option C — Azure App Service (closest to production)

Since auth is already Entra ID, App Service is a natural fit. A Basic B1 plan
runs ~$13/month and supports persistent file storage.

Outline:
1. Create an App Service (Node 22, Linux or Windows).
2. Upload the repo (`az webapp up` or GitHub Actions).
3. Mount Azure Files for `data/` and `uploads/` so they survive deploys.
4. Set the app settings (`JWT_SECRET`, `ENTRA_*`, `CLIENT_URL=https://<app>.azurewebsites.net`, etc.).
5. Add the App Service URL to the Entra app registration's Redirect URIs.

More work than A or B, but it's a realistic preview of the final deployment.

### Option D — A small VPS (DigitalOcean / Linode / Hetzner / Azure VM)

If you want something that looks and runs exactly like the on-prem box but is
reachable from anywhere: spin up a ~$6/month Ubuntu droplet, install Node 22
and PM2, follow the production instructions above but with a Linux path
(`/opt/pdi/...` instead of `C:\PDIApp\...`), and point a Cloudflare DNS record
at it with SSL.

More setup than A–C, but cheap and fully under your control.

### Note on the Entra Redirect URI

Whichever option you choose, the public URL has to be listed as a Redirect URI
in the Azure app registration (Authentication → Single-page application). Until
that's added, MSAL sign-in will fail with `AADSTS50011: Reply URL mismatch`.
You can register multiple URIs on the same app, so the localhost dev URI and
the demo URI can coexist — no need to create a second app registration.

If you just want the stakeholder to poke around without touching Azure at all,
build the client with the `VITE_ENTRA_*` variables blank — the app
automatically falls back to email/password (`admin@pdi.com` + whatever
`ADMIN_PASSWORD` you seeded).

## Application releases and browser updates

Use the existing client build and restart Express with the complete matching
`client/dist` directory. Stage files away from the live server to avoid removing
assets during a build. Keep the previous artifact for rollback. Restore that
artifact and restart to get its original version. Rebuilding the same commit
makes a new build with a new build ID and UTC timestamp.

Each Vite build writes `client/dist/version.json` (`version`, `buildId`,
`buildDate`, `commit`) before compiling and embeds the same values in the
bundle. `commit` comes from Render's `RENDER_GIT_COMMIT`, CI's `GITHUB_SHA` or
the local checkout. `npm run build` then runs `postbuild`, which fails the build
if `index.html`, `version.json` and the assets don't belong together. Render
builds from a shallow clone without the persistent disk, so the release number
itself is assigned by Express at first start (below).

- Render Blueprint sets `QMS_RELEASE_FILE=/var/pdi-data/releases.json` on the
  persistent disk. Apply this setting once to an existing manually managed
  service. Render's demo auth uses development mode, so this setting enables
  release numbering independently of auth.
- Windows/PM2 production defaults to `server/data/releases.json`. Set
  `QMS_RELEASE_FILE` to an absolute persistent path if replacing that folder.
  Keep the file writable, back it up alongside the database, and keep one
  writer per ledger. There is no database migration. If the file is damaged or
  unwritable, the server logs `[Release] Could not assign a release number`
  and still starts, showing the base version; updates are still detected,
  because browsers compare build IDs rather than version numbers.
- A first production start assigns the next patch in the major/minor line in
  `client/package.json` (1.0.0 starts at 1.0.1). Change that base with
  `npm version 1.1.0 --no-git-tag-version` in client for a new line. Commit the
  package and lock files together. Restarts reuse the build ID mapping. A
  release that fails after allocation may leave a gap. Development and test
  builds use the package version and never consume a release number.
- For a pipeline promoting a single artifact across independent environments,
  run `node server/clientHosting.js /persistent/path/releases.json` from the
  repository root once after the build in the packaging job. Distribute the
  same stamped dist everywhere. Use a single persistent pipeline ledger,
  initialized from production if switching from startup allocation. Independent
  rebuilds with separate ledgers cannot coordinate numbers.

Express serves the assigned version in HTML and in `GET /api/version` (public,
no database) from one startup snapshot. `/version.json` answers the same for
tabs running older builds. Preserve the cache headers through IIS, proxies and
CDNs. Verify a direct GET of `/ncrs/new` and `/login` returns
`Cache-Control: no-cache, must-revalidate`, `/api/version` returns
`no-store, no-cache, must-revalidate, max-age=0` with `Pragma: no-cache` and
`Expires: 0`, a listed hashed JS/CSS asset is
`public, max-age=31536000, immutable`, and a missing `/assets/...js` is a 404.
No Firebase or service worker setup is needed.

`client/test/e2e/updates.e2e.cjs` runs this whole cycle automatically against
two real builds (A → B → rollback to A) with Playwright and Chromium:
`node client/test/e2e/updates.e2e.cjs` from the repository root. It overwrites
`client/dist` and uses a temporary database.

### Update smoke test in staging

1. Open release A on the login screen and in two signed-in tabs in separate
   browser contexts for logged-out and signed-in users. Start an NCR with
   text and staged photos. Leave another tab on a bookmarked route.
2. Deploy B to staging. Focus the tabs. An untouched login screen refreshes
   automatically. An active signed-in tab prompts within five minutes.
   Check the badge details against A before updating and B afterward.
3. Defer for 15 minutes. Try Update Now while editing and return to work.
   Verify the draft remains. Test a slow upload and a failed save. Explicit
   discard must wait for writes and ask again after a failed write or new edit.
   Updating the clean tab must preserve its URL and session.
4. Test offline/online, a missing asset, session expiry and a rollback to A.
   Verify retry recovery and no reload loop. Check Entra and local login,
   mobile safe areas, and browser back/forward restoration.

The guard intentionally errs toward confirmation after edits or button-based
actions on the current page, even when a save may have completed; moving to
another page starts afresh. Editors with their own dirty state register it with
`useUnsavedWork()`. It stores no drafts. On the sign-in screen, typed values
block a background reload; pressing Sign In updates first and restores the
email (never the password). Tabs opened before this feature was installed
acquire the checker on their next ordinary navigation or reload.
