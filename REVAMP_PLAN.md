# Flightplan 2026 Revamp Plan

This file tracks progress across sessions on the `revamp` branch. Legacy 2020 code remains intact on `master` for reference (`git show master:<path>`).

## Agreed Architecture & Stack
- **Runtime**: Node.js `>=24.0.0` (CI-tested on Node 24 & 26), TypeScript, ESM (`"type": "module"`)
- **Database**: Built-in `node:sqlite` (`DatabaseSync`) with `PRAGMA user_version` migrations, foreign keys, offer-level storage, and chunked batch queries
- **Date/Time**: `luxon` (IANA timezones from `src/data/generated/airports.json`)
- **Server**: Express 5 + Zod v4 validation (loopback-bound `127.0.0.1` by default)
- **Frontend**: Vite 8 + React 19 + TypeScript + Tailwind CSS v4 (Multi-Month Calendar Grid + Pinned Outbound + Detail Drawer)
- **Acquisition**: Authorized offline import (`flightplan import` from single response / HAR body) as a first-class path alongside Playwright with persistent browser profiles
- **Priority Airlines**: `NH` (ANA Mileage Club) first, then `CX` (Cathay / Asia Miles). Note: `QF` is tracked as a net-new integration (not present in legacy `master`).
- **Testing**: `vitest` + `supertest` + GitHub Actions CI

---

## Milestones

- [x] **Milestone 0 — Repo Prep & Progress Tracker**
  - Create `revamp` branch, update `.gitignore` (`/data/`, `/db/`, `/.profiles/`), add `REVAMP_PLAN.md`, remove legacy JS backend/test files on `revamp`.
- [x] **Milestone 1 — Runtime, Database & API Server**
  - Modern TypeScript/ESM `package.json`, `tsconfig.json`, `vitest.config.ts`.
  - Indexed `node:sqlite` schema & repository (`FlightplanDb`) with batched segment queries.
  - Express 5 server (`/api/health`, `/api/config`, `/api/search`, `/api/stats`) with Zod validation.
  - `scripts/seed-dev-db.ts` for NH/CX test data + `vitest` / `supertest` test suite.
- [x] **Milestone 2 — Modern Web UI (Multi-Month Grid)**
  - Replace `client/` with Vite + React 19 + Tailwind CSS.
  - Search/filter bar (persisted in `localStorage`), color-coded Multi-Month Calendar Grid + Legend, and Flight/Segment detail drawer.
- [x] **Milestone 3 — Core Engine Abstraction & CLI**
  - Port `Query`, `Segment`, `Flight`, `Award`, `BookingClass`, `Results`, `Config` to TypeScript.
  - Playwright `Engine` & `Searcher` with persistent `userDataDir` profiles, interactive `auth` lifecycle, and XHR/JSON interception helpers.
  - CLI (`auth`, `search`, `parse`, `stats`, `cleanup`, `server`) + `mock` engine end-to-end tests.
- [x] **Milestone 4 — Reference Data Pipeline**
  - `scripts/update-data.ts` pulling open airport/timezone/airline/aircraft datasets into generated JSON + `DataStore` helper (`8,798` airports, `986` airlines, `246` aircraft).
- [x] **Milestone 4.5 — Pre-M5 Hardening (External Audit Remediation)**
  - **Runtime & CI**: Pin `node >=24.0.0`, add `.github/workflows/ci.yml` (Node 24 & 26), single engine registry (`src/engines/index.ts`, removing duplicate `ENGINES` in `catalog.ts`).
  - **Schema v2 & Offer-Level Storage**: `PRAGMA user_version = 2` with backup/rollback/version-rejection, `offers` table preserving per-fare status, exact vs `>= N` seat counts, mileage, currency, and `pricingBasis`.
  - **Freshness & Atomic Ingest**: Scope-keyed `isLatestSuccess`, `capturedAt`/`parsedAt`/`parserVersion`, protecting last good observations across failed refreshes & corrupt `--force` re-parses, chunked batch loads.
  - **Untruncated Calendar & Coverage**: `GET /api/calendar` computing exact summaries + per-date coverage (`unchecked`, `checked-empty`, `failed`, `stale`, `available`), paginated `GET /api/search` with `truncated`/`hasMore`.
  - **CLI & Offline Import**: `flightplan import` (single response + HAR body extraction), strict roundtrip date rules (`--return-date` vs `--trip-days`, local calendar arithmetic, explicit opt-in `--include-reverse-boundary` defaulting to `false`), `cleanup --older-than` with shared-file protection, loopback bind (`127.0.0.1`).
  - **UI Hardening**: Pinned outbound bar & cross-month return compatibility checks, longest-segment cabin prominence, dynamic defaults, 13-month window navigation, registry-driven theming, keyboard navigation, spoken ARIA summaries & focus restoration.
  - **Parser & Fixture Safety**: `normalizeAvailabilityStatus` (negative phrases checked first), `fixtureSanitizer` allowlist/pseudonymizer/PII scanner + `npm run check:fixtures`.
- [ ] **Milestone 5 — NH (ANA Mileage Club) Engine**
  - [x] **5A**: `NHParser` (HTML + JSON XHR) + allowlisted synthetic fixtures (`tests/fixtures/nh/`) + offline `vitest` & E2E pipeline tests (`import -> NHParser -> DB -> API/calendar`). Live connectivity unverified (deferred to 5B).
  - [x] **5B (Code-Complete; Live Verification Pending)**: `NHParser` 2026 `rei*` card DOM + `NHSearcher` (`nh@2.0`, dynamic `/rei*/`, `THROTTLING_PROFILES.slow`, human-like UI input, client-side award radio pricing, `±1` day arrow `modify()`, DOM-only reCAPTCHA halt) + sanitized 2026 fixtures & mocked-`Page` unit tests. Live `auth nh` + `search nh` verification pending (T2.4).
- [ ] **Milestone 6 — CX (Cathay / Asia Miles) Engine**
  - [x] **6A**: `CXParser` + allowlisted synthetic fixtures (`tests/fixtures/cx/`) + offline `vitest` & E2E pipeline tests (`import -> CXParser -> DB -> API/calendar`). Live connectivity unverified (deferred to 6B).
  - [x] **6B (Code-Complete; Live Verification Pending)**: `CXParser` 2026 dual-mode (`CALENDAR` + `SCHEDULE_DRIVEN` + `milesInfo/v2.0`) + `CXSearcher` (`cx@2.0`, `IBEFacade`, `THROTTLING_PROFILES.normal`, `li.date-card` `modify()` with 18-query cap, WAF/Queue-IT halt) + sanitized 2026 fixtures & mocked-`Page` unit tests. Live `auth cx` + `search cx` verification pending (T1.4).
- [x] **Milestone 7 — Option 1 Dual-View OTA Search GUI & Live Chrome Orchestrator**
  - [x] **7A**: IATA Metro City Code expansion (`TYO`, `LON`, `NYC`, `PAR`, `SEL`, `OSA`, etc.) across SQLite `/api/search`, `/api/calendar`, and `/api/ribbon` + `GET /api/airports` autocomplete across 8,798 airports + cross-platform `channel: "chrome"` fallback in `Engine` + CX 20-request rolling total burst cap + NH month-scoped calendar & rolling burst window.
  - [x] **7B**: Cross-platform `SystemNotifier` (`darwin` `osascript`, `linux` `notify-send`, `win32` WinRT toast + optional webhook), `AccountSessionManager` (`.profiles/<engine>/default` warm Chrome sessions, non-blocking CAPTCHA/cooldown pause), `LiveSearchQueue` (per-airline single-concurrency workers, `exact` / `step_dates` / `extra_cabin`), and `/api/accounts/*` + `/api/live/jobs/*` + `/api/live/stream` SSE endpoints.
  - [x] **7C**: React 19 Option 1 Dual-View OTA UI (`TopAccountBar` with per-program `Live ON/Muted` lock, `AttentionBanner`, `AirportAutocomplete`, One-Way `OtaSearchBar` with `Swap ⇄` & program toggles, `SevenDayRibbon` with `Fetch ±1d/±3d`, `FilterSortBar`, native-currency `ProgramFlightCard` with external `Book ↗` handoff links, and 1-click toggle to `MultiMonthGrid`).
- [x] **Milestone 8 — AS (Atmos™ Rewards), Oneworld Grouped Flight Cards, Multi-O/D `±Days` & SQLite Redemption Scratchpad**
  - [x] **8A**: `AS` (`Atmos Rewards`, `as@2.0`, `loginRequired: false` anonymous ready, zero-`eval` SvelteKit 2 `devalue` NDJSON + SSR `resolve(...)` deserializer, `18/20m` burst quota, `modify()` 7-day ribbon stepping) + `GroupedFlightCard` Oneworld/cross-program grouping with strict per-program inventory isolation & lowest-first (`Economy → First`) cabin ordering + [AUDIT_AND_RECON_NOTES.md](AUDIT_AND_RECON_NOTES.md) recording `AS`/`AV`/`BA` 2026 live recon & multi-airport rules.
  - [x] **8B**: Multi-Origin/Destination (`1..4` chips with fuzzy city presets & per-engine `supportedMetros` live-verified compression), One-Way `± Days` (`Exact / ±1d / ±2d / ±3d / ±7d`), 60-minute Delta-Only live skip, partial-burst `paused_cooldown` + manual `Continue Remaining`, `Sectioned by Day` vs `Best Across Window` multi-day list, and SQLite v3 single-list `ScratchpadDrawer` (slide-over + wide-screen dock, `Primary`/`Backup` native wallet totals, open-jaw/stay indicators, live `Gone on last check` sync, `↻ Re-check Live`, and `Copy Markdown`).
- [x] **Milestone 9 — AV (Avianca LifeMiles) & BA (British Airways Club) Engines**
  - [x] **9A (`AV`, `av@2.0`)**: `AVParser` (public `AP/ST/SR/DY` vs gated `AD/SD/DD/RD` *lifemiles+* filtering, `flightsDetail[]` overnight multi-segment parsing, per-pax `totalMiles`/`usdTaxValue` scaling, `tripsList: null` sold-out handling) + `AVSearcher` (DOM `/fly/find` & `/air-redemption` `Edit` automation, passive `find-flight-private` JSON capture with `sch` stripping, `10/20m` burst cap, `supportedMetros: {}` auto-expansion) + sanitized fixtures & unit tests.
  - [x] **9B (`BA`, `ba@2.0`)**: `BAParser` (direct + connecting + mixed-cabin `.cabinName span[data-cabin]`, `OptionNumber` segment RBDs, `.message-number-of-seats` exact seat counts, per-pax Avios/cash fee quote sidecars) + `BASearcher` (`#plan_redeem_trip` -> `label[for="oneWay"]` -> `ul#destChoices > li[id="<CODE>"]` -> 2-hop POST `#flt_selection_form` -> deduplicated sequential `/device-all` Avios + RFS quote -> `TabSelection` 7-day ribbon `modify()`, `supportedMetros: { LON, NYC, TYO }`) + sanitized fixtures & unit tests.
- [x] **Milestone 10 — Native Chrome CDP, Mobile O(1) Programs Hub, Aligned CLI/GUI Defaults, Export/Import Parity & Program Ordering**
  - **Native Chrome CDP (`src/core/nativeBrowser.ts` + `Engine.ts`)**: Spawns the user's native Chrome/Edge binary directly with `--user-data-dir` + ephemeral loopback `--remote-debugging-port` (zero `--no-sandbox` / `--enable-automation` flags, resolving Akamai `ERR_HTTP2_PROTOCOL_ERROR` on Cathay sign-in) and attaches via `chromium.connectOverCDP()` with clean `Browser.close` cookie flush, `FLIGHTPLAN_CDP_URL` attach support, and graceful Playwright fallback.
  - **Mobile O(1) Sticky Header & Metro Autocomplete Cleanup**: Compact 52px single-row `TopAccountBar` with Programs & Live Quotas Hub popover/bottom sheet, horizontally scrollable mobile `Programs:` strip, and removed duplicate `MULTI-CHIP` presets for cities with native IATA `METRO` codes (`src/data/metros.ts`).
  - **Aligned GUI/CLI Defaults (`src/core/defaults.ts`)**: Single source of truth for Search (`oneWay: true`, `partners: true`, `cabin: 'economy'`, `quantity: 1`, `freshnessTtlHours: 6`) and Export (`scope: 'all'`, `format: 'json'`, `includeWaitlisted: true`, `includeScratchpad: true`, `gzip: false`) defaults plus default per-engine `.har` URL matches exposed on `/api/config`.
  - **Byte-Identical Export / Import (`src/core/bundleTransfer.ts`, `src/core/offlineImport.ts`, `/api/transfer/*`, `flightplan export` / `import`, `ImportExportModal.tsx`)**: Zero-PII portable JSON bundle (`flightplan-bundle/v1`) with transactional idempotent merge, long-format 22-column CSV (1 row per `flight × cabin offer`), gzip support, and raw `.har`/`.json`/`.html` airline capture upload sharing one parser pipeline.
  - **Custom Program Order**: `↑` / `↓` reordering inside the Programs Hub (persisted in `localStorage`) controlling Programs Hub, `OtaSearchBar` chips, live search engine execution order, and `GroupedFlightCard` program ordering.
- [ ] **Milestone 11 — Live E2E Smoke Verification (`CX`, `NH`, `AS`, `AV`, `BA`)**
  - Verify OOB native Chrome CDP sign-in (`CX` / `NH` / `AV` / `BA`) and live search ingestion across all 5 engines (`AS` anonymous + 4 authenticated sessions) through the LAN OTA GUI and CLI.

---

## Resuming in a New Session
Say: *"Continue `REVAMP_PLAN.md` — start Milestone X"* (where `X` is the next unchecked item above).
