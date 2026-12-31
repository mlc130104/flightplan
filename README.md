# Flightplan 2.0 (OTA Award Search GUI & CLI)

Local-first airline award availability scraper, offline capture parser, SQLite cache, Express 5 API server, and dual-view OTA web explorer built on **Node.js 24+**, **TypeScript**, **`node:sqlite`**, **Playwright (Native Chrome CDP)**, **Vite 8**, and **React 19**.

> Legacy 2020 code (`v0.3.51`) remains preserved on the `master` branch (`git show master:<path>`). Project roadmap and empirical 2026 airline recon notes live in [REVAMP_PLAN.md](REVAMP_PLAN.md) and [AUDIT_AND_RECON_NOTES.md](AUDIT_AND_RECON_NOTES.md).

---

## Supported Airline Programs

| Code | Loyalty Program | Sign-In Required | Native Metro Umbrellas (`supportedMetros`) | Points / Taxes | Safe Burst Limit (20m rolling) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **AS** | Alaska Atmos™ Rewards (`as@2.0`) | **No** (works anonymously) | `TYO` | `pts` + `USD` | `18` queries (`15–25s` pace) |
| **CX** | Cathay / Asia Miles (`cx@2.0`) | Yes (`.profiles/cx/default`) | `TYO` | `mi` + `HKD` | `20` total requests (`12–20s` pace) |
| **NH** | ANA Mileage Club (`nh@2.0`) | Yes (`.profiles/nh/default`) | `TYO` | `mi` + `JPY`/`HKD` | `5` queries (`30–45s` pace) |
| **AV** | Avianca LifeMiles (`av@2.0`) | Yes (`.profiles/av/default`) | *(auto-expands metros)* | `mi` + `USD` | `10` queries (`30–45s` pace) |
| **BA** | British Airways Club (`ba@2.0`) | Yes (`.profiles/ba/default`) | `LON`, `NYC`, `TYO` | `Avios` + local currency | `10` queries (`20–35s` pace) |

*(A built-in `MOCK` engine is also available for offline CLI/pipeline testing.)*

---

## From-Scratch Setup Guide

### 1. Prerequisites

- **Node.js `>=24.0.0`** (tested in CI on Node 24 & Node 26; uses Node's built-in `node:sqlite`, so no C++ native SQLite build tools are required).
- **npm** (bundled with Node.js).
- **Google Chrome** or **Microsoft Edge** installed locally (recommended for out-of-the-box Native Chrome CDP sign-in).
  - *Optional fallback only:* If you do not have Chrome or Edge installed, install Playwright's bundled Chromium with `npx playwright install chromium`.

### 2. Clone & Install Dependencies

```bash
git clone https://github.com/mlc130104/flightplan.git
cd flightplan
git checkout revamp

# Install backend/CLI and frontend dependencies
npm ci
npm --prefix client ci
```

### 3. Optional: Seed Sample Data or Refresh Reference Datasets

If you want to explore the GUI immediately before running any live airline queries, seed a sample local SQLite database (`db/database.sqlite3`):

```bash
npm run seed
```

To regenerate the offline aviation lookup tables (`src/data/generated/` — 8,798 airports with IANA timezones, 986 airlines, 246 aircraft):

```bash
npm run update-data
```

### 4. Start the Application

#### Option A: Local Development Mode (Hot Reload)

Starts the Express 5 API server (`http://127.0.0.1:5000`) and Vite React dev server (`http://localhost:5173`) together:

```bash
npm run dev
```

Open **http://localhost:5173** in your browser.

#### Option B: Production Single-Port Mode

Build both backend and frontend once, then serve everything on a single port:

```bash
npm run build
npm run build:client
npm run cli -- server --static-dir client/dist
```

Open **http://127.0.0.1:5000** in your browser.

#### Option C: Private LAN / Mobile Access (Home Wi-Fi or Tailscale)

By default, Flightplan binds strictly to loopback (`127.0.0.1`). To open the OTA GUI from your phone or another device on your **private LAN or Tailscale network** (never expose directly to the public internet):

**Production single-port on LAN (recommended):**

```bash
# macOS / Linux / Windows PowerShell
npm run build
npm run build:client
npm run cli -- server --host 0.0.0.0 --port 5000 --static-dir client/dist
```

Then open `http://<YOUR_PC_LAN_IP>:5000` on your phone or tablet.

**Development mode on LAN:**

```powershell
# Windows PowerShell (two terminals)
# Terminal 1 (API server):
$env:HOST="0.0.0.0"; npm run dev:server
# Terminal 2 (Vite GUI):
npm --prefix client run dev -- --host 0.0.0.0
```

```bash
# macOS / Linux (two terminals)
HOST=0.0.0.0 npm run dev:server
npm --prefix client run dev -- --host 0.0.0.0
```

### 5. Signing In to Airline Programs (Out-of-the-Box Native Chrome CDP)

- **Alaska (`AS`)** starts **Ready** immediately with no login required.
- For **`CX`**, **`NH`**, **`AV`**, and **`BA`**:
  1. Open the **Programs Hub** pill in the top-right header (`X/Y Live`) and click **Sign in Chrome** next to an airline (or run `npm run cli -- auth cx` in the terminal).
  2. Flightplan spawns your native Chrome/Edge directly with an isolated profile directory (`.profiles/<engine>/default`) and an ephemeral loopback CDP port — **without** Playwright's `--no-sandbox` / automation wrapper that can trigger Akamai `ERR_HTTP2_PROTOCOL_ERROR` on Cathay sign-in.
  3. Complete normal sign-in (including any 2FA / OTP / CAPTCHA) directly in that browser window. Flightplan never stores plaintext passwords and never attempts to bypass anti-bot challenges.
  4. Once logged in, cookies persist inside `.profiles/<engine>/default` across sessions. Click **Verify** (if needed) to mark the program **Ready**.

---

## GUI Function Guide (Flightplan OTA)

### 1. Sticky Top Bar & Programs Hub (`TopAccountBar`)
- **Compact Single-Row Header (`52px`):** Designed for both desktop and mobile screens; displays connection status (`Live` SSE stream vs `Offline` cache), cached itinerary/offer count, **Programs Hub** pill (`X/Y Live`, `Searching`, or `N Alert`), **Scratchpad** counter, and **Alerts** permission toggle.
- **Programs & Live Quotas Hub:** Clicking the Programs pill opens a desktop popover / mobile bottom sheet containing:
  - Per-program sign-in actions (**Sign in Chrome**, **Verify**, **Resume**, and **Close** warm browser).
  - Live **20-minute rolling burst quota meter** and recommended pacing hint for each airline.
  - Per-program **`Live ON` / `Muted`** lock (plus bulk **Mute All / Unmute All**) so muted accounts are guaranteed to receive zero live network calls while still displaying their SQLite cache.
  - **`↑` / `↓` Custom Program Order** (persisted in `localStorage` with a **Reset** link): controls display order across the Programs Hub, the `Programs:` bar, multi-program grouped flight cards, and the order in which live searches run across programs.
  - **Import / Export** button opening the shared data transfer modal.
- **Attention Banner & OS Notifications:** Whenever a program hits a CAPTCHA, cooldown, WAF block, or expired session, that single program pauses without interrupting other programs, triggers an OS desktop notification (macOS / Linux / Windows + optional webhook), and surfaces a **Resume** action in `AttentionBanner`.

### 2. Multi-Origin / Multi-Destination & Target Scan Range Search (`OtaSearchBar`)
- **Programs Strip:** Toggle which airline programs are included in cache views and live fetches (single-row swipeable on mobile).
- **Multi-Airport & Fuzzy City Inputs (`1–4` Origins × `1–4` Destinations):**
  - Search by IATA airport code, city name, or country across 8,798 airports.
  - Pure IATA metro codes (`TYO`, `LON`, `NYC`, `PAR`, `SEL`, `OSA`, etc.) expand automatically in SQLite and are compressed or expanded per airline during live scraping based on each engine's empirically verified `supportedMetros` whitelist.
  - Cities with colliding IATA airport/city codes (`Shanghai -> PVG+SHA`, `Taipei -> TPE+TSA`, `Bangkok -> BKK+DMK`, `Bay Area -> SFO+OAK+SJC`, `Los Angeles -> LAX+SNA+BUR+ONT`, `Greater Bay -> HKG+MFM+CAN`) insert explicit airport chips so airports are never silently dropped.
  - **Swap `⇄`** reverses all origin and destination chips in one click for return-leg hunting.
- **Target Scan Range (`Scan Start → Scan End`, up to `31` days):** Pick any exact 1-to-31 day inclusive travel window (matching CLI `-s` / `-e`), use quick span presets (`1d`, `3d`, `5d`, `7d`, `14d`) or `<` / `>` range shifters, choose target **Cabin** (ordered lowest → highest: `Economy → Prem. Economy → Business → First`) and **Pax (`1–9`)**.
- **Smart Delta-Only `Fetch Live`:**
  - **Skip cached (`<6h`)** is enabled by default (aligned with CLI `--ttl-hours 6`), skipping `(engine, origin, destination, date)` cells checked within the last 6 hours; uncheck to force-refresh.
  - Scans sequentially in chronological order (`Scan Start → Scan End`) per route pair to maximize airline in-page date stepping (`CX` `upsell`, `NH` `±1d` arrow `modify()`, `AS` `__data.json`, `BA` `TabSelection`).
  - Shows a live per-program burst preview (`willRunNow / quotaRemaining`, skipped cached count, and any metro compression).
  - Prompts for confirmation if a single program would exceed **15 uncached queries**.
  - If a batch exceeds an airline's remaining 20-minute burst limit, excess cells pause cleanly (`paused_cooldown`) so you can click **Continue Remaining** manually after cooldown — never running unattended background scrapes.
- **Cached Routes Bar:** Quick-jump chips to any previously scraped route in SQLite (auto-setting the Target Scan Range to that route's cached dates, capped at 31 days).

### 3. Target Scan Strip & 12-Month Calendar Dual View
- **Target Scan Strip / Context Ribbon (`SevenDayRibbon`):** For multi-day ranges (`2–31d`), displays every day in `[Scan Start → Scan End]` with lowest cached mileage and coverage state so you can narrow down to one day or click **Show All N Days**; for single-day ranges (`1d`), displays a **7-Day Context Ribbon** (`±3d`) with `Fetch ±1d Live` / `Fetch ±3d Live` quick-step buttons.
- **12-Month Calendar (`MultiMonthGrid`):** Switch via the **12-Month Calendar** tab to inspect untruncated per-day coverage (`available`, `checked-empty`, `failed`, `stale`, `unchecked`) across a rolling 12-month window. Clicking any date jumps straight back into **Flight List** on that date.

### 4. Grouped vs. Per-Program Flight Cards & Filtering
- **Grouped by Flight (`GroupedFlightCard`, default)** vs **By Program (`ProgramFlightCard`)** toggle:
  - Groups identical physical flights across programs (e.g., an Oneworld flight visible on `CX`, `AS`, and `BA`) into one card with cabin columns ordered **lowest → highest (`Economy → Prem. Economy → Business → First`)**.
  - **Strict Per-Program Inventory Isolation:** Seat counts (`2 seats` exact vs `4+ avail`), waitlist status, points/Avios, taxes/fees, and freshness timestamps are strictly scoped per loyalty program and are never copied or inferred across programs.
  - Expanding **Flight Details** reveals segment-by-segment aircraft, layovers, and per-program RBD booking codes.
  - Each program row has an external **`Book on <Airline> ↗`** handoff link that opens in a new browser tab without disturbing warm scraping Chrome windows.
- **Multi-Day Layout & Filters (`FilterSortBar`):** Switch between **Sectioned by Day** (default) and **Best Across Window**, filter by Cabin, **Nonstop Only**, **Confirmed Seats Only**, **Own Metal Only**, **Exclude Mixed Cabin**, and Operating Airline, sort by Recommended / Lowest Miles / Shortest Duration / Departure Time, and trigger on-demand extra-cabin fetches for single-cabin engines like `NH`.

### 5. Persistent Redemption Scratchpad (`ScratchpadDrawer`)
- Stored in SQLite (`scratchpad_items`, Schema v3) so desktop and mobile/LAN sessions share one itinerary builder.
- Opens as a slide-over drawer by default, with a **Dock Side-by-Side** toggle on wide screens.
- Click **`+ Pin`** on any `flight × program × cabin` offer to save it as a **Primary** or **Backup** candidate:
  - Calculates **Required Points & Taxes** per program in native currencies (`× pax`, Primary legs only).
  - Displays chronological stay-duration and open-jaw gap markers between pinned legs.
  - Automatically syncs against newer searches with **`Confirmed`**, **`Changed`**, or **`Gone on last check`** badges (never silently deleting sold-out pins).
  - Supports 1-click **`↻ Re-check Live`** per pin and **`Copy Markdown`** export for trip notes.

### 6. Import & Export Modal (`ImportExportModal`)
- Accessible from **Programs Hub → Import/Export**; shares the exact same backend serializer and importer as the CLI (**byte-for-byte identical output**).
- **Export Tab:**
  - **Scope:** Full Database (default) or **Use Current Search Filter** (active programs, origins, destinations, date window, cabins).
  - **Format:** **Portable JSON (`flightplan-bundle/v1`)** (lossless requests, awards, segments, offers, and Scratchpad pins; zero cookies, tokens, local file paths, or PII) or **Spreadsheet CSV** (22-column long format, 1 row per `flight × cabin offer`).
  - **Options:** Include Waitlisted Offers (`true`), Include Scratchpad Pins (`true`, JSON only), Compress `.gz` (`false`), plus a live equivalent `flightplan export ...` command preview.
- **Import Tab:**
  - Drag or select `.json`, `.json.gz`, `.har`, or `.html` files.
  - Automatically detects `flightplan-bundle/v1` files for 1-click idempotent merge (skipping duplicates safely).
  - For raw airline captures or DevTools `.har` exports, reveals compact route/date metadata and pre-fills the engine's default HAR URL substring match.

---

## CLI Reference

Run commands during development via `npm run cli -- <command>` (or `npx tsx bin/flightplan.ts <command>`), or after `npm run build` via `node dist/bin/flightplan.js <command>`.

### Aligned GUI & CLI Defaults (`src/core/defaults.ts`)

| Setting | Shared Default | Override in CLI |
| :--- | :--- | :--- |
| Trip direction | **One-way** (`true`) | `--roundtrip` (with `--return-date` or `--trip-days`) |
| Partner awards | **Included** (`true`) | `--no-partners` |
| Target cabin | **`economy`** | `-c, --cabin <economy\|premium\|business\|first>` |
| Passengers | **`1`** | `-q, --quantity <1..9>` |
| Cache freshness TTL | **`6` hours** | `--ttl-hours <hours>` or `--force` |
| Export scope & format | **Full DB, JSON (`flightplan-bundle/v1`)** | `--format csv`, `-w`, `-f`, `-t`, `-s`, `-e`, `-c` |
| Export waitlisted / scratchpad / gzip | **Included / Included / Uncompressed** | `--open-only`, `--no-scratchpad`, `--gzip` |

### Commands

#### `auth <engine>`
Launch a persistent headed Chrome/Edge window (via Native Chrome CDP) to sign in to an airline account and save cookies/storage under `.profiles/<engine>/<account>/`.

```bash
npm run cli -- auth cx
npm run cli -- auth nh --account work --channel msedge --timeout 300
```

Options: `-a, --account <name>` (`default`), `--profile-dir <dir>`, `--channel <chrome|msedge|chromium>` (`chrome`), `--cdp-url <url>`, `--timeout <sec>` (`300`). Exits non-zero if sign-in is not confirmed before `--timeout`.

#### `search`
Search an airline website over a single date or date range and ingest results into SQLite.

```bash
# Default one-way Economy + partners, skipping cells fresher than 6h
npm run cli -- search -w cx -f HKG -t TYO -s 2027-05-01 -e 2027-05-03

# Business class, 2 passengers, force-refresh, own metal only
npm run cli -- search -w nh -f HKG -t TYO -s 2027-05-04 -c business -q 2 --no-partners --force

# Round-trip with fixed return date or rolling trip length
npm run cli -- search -w as -f HKG -t TYO -s 2027-05-01 --roundtrip --return-date 2027-05-08
npm run cli -- search -w ba -f LON -t NYC -s 2027-05-01 -e 2027-05-03 --trip-days 7

# Offline end-to-end smoke test using the built-in MOCK engine
npm run cli -- search -w MOCK -f HKG -t HND -s 2027-05-04
```

Key options: `-w, --website <engine>`, `-f, --from <iata>`, `-t, --to <iata>`, `-s, --start <YYYY-MM-DD>`, `-e, --end <YYYY-MM-DD>`, `-c, --cabin <cabin>`, `-q, --quantity <n>`, `-o, --oneway`, `--roundtrip`, `--return-date <date>`, `--trip-days <days>`, `--include-reverse-boundary`, `-p, --partners`, `--no-partners`, `-a, --account <name>`, `--profile-dir <dir>`, `--channel <chrome|msedge|chromium>`, `--cdp-url <url>`, `--auth-timeout <sec>` (`300`), `--no-interactive-auth`, `--ttl-hours <hours>`, `--force`, `--headless`, `--no-parse`, `--db <path>`, `--data-dir <dir>`. When run headed without `--no-interactive-auth`, `search` automatically waits for interactive sign-in if the session is signed out, and profile locks prevent concurrent CLI/server collisions on the same `.profiles/<engine>/<account>/` directory.

#### `export`
Export SQLite search results as Portable JSON (`flightplan-bundle/v1`) or 22-column long-format CSV — byte-identical to the GUI Export modal.

```bash
# Full database portable JSON backup (gzipped automatically when ending in .gz)
npm run cli -- export --out backup.json.gz

# Filtered open-only CSV for spreadsheets (supports IATA metros like TYO)
npm run cli -- export --format csv --engine CX,AS --from HKG --to TYO --start 2027-05-01 --end 2027-05-07 --open-only --out hkg-tyo.csv

# JSON export to stdout without Scratchpad pins
npm run cli -- export --no-scratchpad
```

Options: `-o, --out <path>` (stdout if omitted), `--format <json|csv>`, `-w, --engine <codes>`, `-f, --from <codes>`, `-t, --to <codes>`, `-s, --start <date>`, `-e, --end <date>`, `-c, --cabin <cabins>`, `--open-only`, `--no-scratchpad`, `--gzip`, `--db <path>`.

#### `import`
Import either a portable **Flightplan JSON bundle** (`.json` / `.json.gz`, auto-detected) or an authorized **raw airline response / DevTools HAR** (extracting only the single matching response body and discarding all cookies/headers).

```bash
# 1. Merge a Flightplan bundle (idempotent; auto-detected by --bundle or --file)
npm run cli -- import --file backup.json.gz

# 2. Import a saved raw airline JSON or HTML response
npm run cli -- import -w av -f BOG -t JFK -s 2026-06-15 -q 2 --file response.json

# 3. Import a single matching response from a DevTools HAR (url-match auto-defaults per engine)
npm run cli -- import -w cx -f HKG -t NRT -s 2027-05-04 --har capture.har
npm run cli -- import -w ba -f LON -t NYC -s 2027-03-10 --har ba.har --url-match redeem/execclub
```

Options: `--bundle <path>`, `--file <path>`, `--har <path>`, `--url-match <pattern>`, `-w, --website <engine>`, `-f, --from <iata>`, `-t, --to <iata>`, `-s, --start <date>`, `--return-date <date>`, `-c, --cabin <cabin>`, `-q, --quantity <n>`, `-p, --partners`, `--no-partners`, `-a, --account <scope>`, `--asset-name <name>`, `--asset-type <json|html>`, `--captured-at <iso>`, `--db <path>`, `--data-dir <dir>`.

#### `parse`
Re-parse stored raw captures in `data/` into the SQLite `awards`, `segments`, and `offers` tables without making network requests.

```bash
npm run cli -- parse -w cx --force -v
npm run cli -- parse --prune-failed
```

#### `stats`
Print total requests, itineraries, offers, and per-route date coverage from SQLite.

```bash
npm run cli -- stats
```

#### `cleanup`
Remove orphaned, expired, or failed requests and unshared asset files (preserves files still referenced by another request).

```bash
npm run cli -- cleanup --older-than P30D --prune-failed --dry-run
npm run cli -- cleanup --older-than PT24H
```

#### `server`
Start the Express 5 API server (and optionally serve the built React client from `--static-dir`).

```bash
npm run cli -- server --host 127.0.0.1 --port 5000 --db db/database.sqlite3 --static-dir client/dist
```

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Bind address for `npm run server` / `flightplan server` (`0.0.0.0` for private LAN) |
| `PORT` | `5000` | HTTP port for the Express 5 API server |
| `FLIGHTPLAN_DB` | `db/database.sqlite3` | Path to the SQLite database file |
| `FLIGHTPLAN_STATIC_DIR` | *(unset)* | Built frontend directory to serve (e.g., `client/dist`) |
| `FLIGHTPLAN_LIVE_DATA_DIR` | `data/live` | Directory for live-captured raw JSON/HTML/screenshots |
| `FLIGHTPLAN_BROWSER_CHANNEL` | `chrome` | Preferred browser (`chrome`, `msedge`, or `chromium`) |
| `FLIGHTPLAN_BROWSER_EXECUTABLE` | *(auto-detected)* | Explicit path to a local Chrome/Edge binary for Native CDP |
| `FLIGHTPLAN_CDP_URL` | *(unset)* | Attach directly to an existing Chrome CDP endpoint (e.g., `http://127.0.0.1:9222`) |
| `FLIGHTPLAN_DISABLE_NATIVE_CDP` | *(unset)* | Set to `1` to force Playwright `launchPersistentContext` instead of Native Chrome CDP |
| `FLIGHTPLAN_ALERT_WEBHOOK_URL` | *(unset)* | Optional webhook URL for attention/CAPTCHA/cooldown notifications alongside OS toasts |

---

## Verification & Quality Checks

Run the full typecheck, unit/integration test suite, fixture PII scanner, and production builds:

```bash
npm run typecheck
npm run typecheck:client
npm test
npm run test:client
npm run check:fixtures
npm run build
npm run build:client
```

---

## Security, Privacy & Session Cleanup

- **Loopback by default:** The server binds to `127.0.0.1` unless you explicitly pass `--host 0.0.0.0` / `HOST=0.0.0.0`. `validateStaticDir()` refuses to serve the workspace root or any directory containing `.profiles/`, `data/`, or `db/`.
- **Zero credentials or PII in Git or exports:** `.profiles/`, `data/`, `db/`, `*.har`, `.env*`, and `config/accounts.*` are gitignored; `flightplan-bundle/v1` exports strip local file paths, cookies, and tokens; and `npm run check:fixtures` scans `tests/fixtures/` for PII, cookies, auth headers, and unrecognized binaries.
- **No anti-bot bypass:** CAPTCHAs, Queue-IT, WAF blocks, and 2FA/OTP challenges always pause and surface to the user for manual handling.

To wipe all saved browser sessions, raw captures, and local SQLite databases on your machine:

```bash
# macOS / Linux
rm -rf .profiles data db

# Windows PowerShell
Remove-Item -Recurse -Force .profiles, data, db
```
