# Flightplan 2026 Revamp Plan (External Audit Edition)

**Repository Branch:** `revamp` (HEAD `2e34265`; legacy v0.3.51 preserved intact on `master` at `a766d01`)  
**Scope:** Modernization of the Flightplan airline award availability scraper, offline parser, SQLite store, API server, and web explorer  
**Priority Carriers:** `NH` (ANA Mileage Club) first, then `CX` (Cathay / Asia Miles)  
**Key Product Decision:** Replace the legacy D3.js concentric-ring radial chart with a **responsive Multi-Month Calendar Grid** and slide-over itinerary drawer.

---

<!-- REVIEW START -->
> **External review · Decision — Proceed with offline development. Hold live rollout.**
>
> The supplied master archive identifies commit `a766d0181ef343c14432a01f94b1edad0d1b7484`. I reviewed its source and this plan. The archive does not contain the TypeScript revamp at `2e34265`. Treat the milestone statuses, test counts and linked TypeScript line numbers below as author-reported. No application tests, account logins or carrier searches were run.
>
> The first release should let a user tell whether a date was searched, when it was checked, and whether the whole party can travel. Prioritize those guarantees ahead of additional carriers or chart types. Comments marked **Master** cite inspected code. **Plan** identifies design recommendations to verify on revamp.
<!-- REVIEW END -->

## 1. Executive Summary & Goals

Flightplan originally shipped in 2018–2020 on Puppeteer 1.x, `better-sqlite3` 4.x, Moment.js, Express 4, Create React App 1.x, MobX 4, and a D3 v5 radial-ring visualization. The 2026 revamp rebuilds the application from the ground up on modern Node/TypeScript/React primitives while retaining its strongest architectural idea: **decoupling expensive browser capture from cheap, repeatable offline parsing**.

Core design principles:
1. **Zero paid third-party scraping dependencies** — no CAPTCHA-solving services or residential proxy marketplaces; interactive user-assisted authentication via persistent Playwright browser profiles.
2. **Deterministic offline parsing & testability** — raw responses are saved to disk and re-parsed offline against anonymized fixtures.
3. **Clarity-first Multi-Month Calendar Grid UI** — prioritize multi-program side-by-side readability, direct cabin/waitlist visibility, and zero-magic React state over bespoke SVG charts.
4. **Incremental carrier rollout** — prove the full stack end-to-end on `NH` and `CX` before expanding to other legacy carriers (`AC`, `AS`, `BA`, `DL`, `KE`, `QF`, `SQ`).

---

## 2. Architecture Comparison (Legacy 2020 vs. Revamp 2026)

| Layer | Legacy (`master`, 2018–2020) | Revamp (`revamp`, 2026) | Rationale |
| :--- | :--- | :--- | :--- |
| **Runtime & Language** | CommonJS JS, legacy Node | Node.js `>=22.5.0`, strict TypeScript (`tsc`), ESM (`"type": "module"`) | End-to-end type safety, native ESM, no transpilation shims for runtime features. |
| **Database** | `better-sqlite3` v4 (native C++ addon) | Built-in `node:sqlite` (`DatabaseSync`), WAL mode, FK enforcement, secondary indexes | Eliminates native compilation failures across Node upgrades; batched segment queries prevent N+1 reads. |
| **Date / Time** | `moment` + `moment-timezone` | `luxon` + IANA timezones from generated airport dataset | Replaces deprecated Moment stack with immutable timezone-aware calculations. |
| **API Server** | Express 4, unvalidated query strings | Express 5 + Zod v4 validation (`src/server/app.ts`) | Strict input validation (IATA codes, ISO dates, cabin/engine enums, limits) and structured HTTP error responses. |
| **Web UI** | CRA (`react-scripts` 1.1.4 + `react-app-rewired`), React 16, MobX 4 decorators, **D3 v5 radial rings (`d3.pie` / `d3-tip`)** | Vite 8, React 19, TypeScript, Tailwind CSS v4, `lucide-react`, **Multi-Month Calendar Grid + Detail Drawer** | Eliminates abandoned build toolchain and fragile imperative D3 DOM code; dramatically improves multi-program scanability (see Section 3). |
| **Browser Automation** | Puppeteer 1.x + custom JS evasion scripts | Playwright (`^1.66.0`) + persistent `userDataDir` profiles + interactive `auth` command + XHR/JSON interception | Standard cross-platform browser driver; handles modern 2FA/OTP via human-in-the-loop profile persistence. |
| **Reference Data** | Static outdated lookup tables | Scripted open-data pipeline (`OurAirports` + `OpenFlights` + `tz-lookup` + 2026 overrides) | Reproducible refreshes (8,798 airports, 986 airlines, 246 aircraft) with modern 2026 alliances and fleet codes (e.g., `A35K`, `A21N`, `78X`, `JX`, `AZ`). |
| **Testing** | Jest 23 | Vitest 5 + Supertest (root + client workspaces) | Fast native ESM/TS testing across domain models, SQLite, API, ingestion pipeline, and UI logic. |

---

<!-- REVIEW START -->
> **Review 01 · Plan · Correct the runtime requirement before M5.** On the Node 22 line, [Vite 8 requires 22.12 or later](https://vite.dev/blog/announcing-vite8). The stated 22.5 floor permits installs that cannot build the client. Pin a supported Node 24 patch in development and CI, then verify a clean lockfile install, an in-memory SQLite read/write, both typechecks, both test suites and a production build. Advertise only versions exercised by CI.
>
> **Master · Scope correction.** `src/engines/index.js:5–12` registers eight engines, including NH and CX. QF is absent. Track QF as a new integration unless another baseline establishes prior support.
<!-- REVIEW END -->

## 3. UI Architecture Decision: Switch to Multi-Month Calendar Grid

### Why Retire the Legacy D3 Radial Rings?
The legacy frontend rendered availability as concentric circular wedges (`d3.pie` / `d3.arc` in `master:client/src/components/Chart.js`). In practice, that design had four structural drawbacks:
1. **Single-engine color collapse:** Each date wedge could only be filled with one color (chosen by the alphabetically first engine with inventory), hiding overlapping `NH` + `CX` availability behind hover tooltips.
2. **Poor scanability across dates & weekdays:** Reading day-of-week alignment (weekends, Friday departures, multi-month windows) on curved arcs is slower than on a standard 7-column calendar.
3. **High maintenance & weak accessibility:** Imperative `d3.select` updates bridged to MobX `autorun`, custom tooltip positioning, and non-semantic SVG paths complicated keyboard navigation, mobile responsiveness, and unit testing.
4. **Dead build chain:** Relied on `react-scripts 1.1.4`, `react-app-rewired`, and Babel 6 legacy decorators.

### Multi-Month Calendar Grid Design (Implemented in Milestone 2)
The revamped client ([App.tsx](../client/src/App.tsx)) adopts a clean, dark-themed, responsive grid architecture:

- **Responsive Multi-Month Layout** ([MultiMonthGrid.tsx](../client/src/components/MultiMonthGrid.tsx), [calendar.ts](../client/src/lib/calendar.ts)):
  - Displays up to 13 months in a responsive `1 / 2 / 3`-column CSS grid (`grid-cols-1 md:grid-cols-2 xl:grid-cols-3`) with standard `Sun–Sat` columns and distinct weekend/today styling.
  - Every date cell renders **per-program summary pills simultaneously** (e.g., `NH F/J` in emerald, `CX J/W` in blue), total matching award count, **dashed amber badges for waitlist-only dates**, and an inbound-only arrow (`←`) for return legs in roundtrip views.
  - Cells are native accessible `<button>` elements (disabled when empty, ring-highlighted when selected).
- **Search & Filter Controls** ([SearchBar.tsx](../client/src/components/SearchBar.tsx), [useSearchSettings.ts](../client/src/hooks/useSearchSettings.ts), [filters.ts](../client/src/lib/filters.ts)):
  - **Server-queried filters:** Origin/destination IATA (with swap), start/end dates, direction (`oneway` / `roundtrip`), passenger count (`1–9`), cabins (`first`, `business`, `premium`, `economy`), and programs (`NH`, `CX`).
  - **Instant client-side filters:** Max stops (any / nonstop / max 1), partners, waitlisted fares (`@` suffix), non-saver fares, mixed-cabin itineraries, and dynamically extracted operating carriers.
  - **Quick-route pills & persistence:** Settings persist in `localStorage` (`flightplan_v2_settings`), auto-seed from `/api/stats` on first visit, and expose clickable cached-route shortcuts.
- **Slide-Over Itinerary Drawer** ([AwardDetailDrawer.tsx](../client/src/components/AwardDetailDrawer.tsx)):
  - Keyboard (`Escape`) and backdrop-dismissible detail panel grouping **Outbound** and **Return** awards for the selected date.
  - Displays program badge, cabin, mixed-cabin/partner tags, mileage + fees, individual Open/Waitlist fare tokens, seat quantity, total duration, stops, and a per-segment timeline (flight number, operating airline, aircraft name, cabin/booking code, departure/arrival times with `+Nd` lag indicators, and layover durations).
- **Operational Boundary:** The web UI is intentionally a **read-only explorer** over the local SQLite database; live scraping remains isolated to the CLI.

---

<!-- REVIEW START -->
> **Review 02 · Master + plan · Keep the grid and add a pinned outbound.** `client/src/components/Chart.js:88–99` selects the first sorted engine for the fill. Lines 400–414 still show all engines in the tooltip. Separate pills improve comparison. Preserve access to every program by making “+N more” open the complete list.
>
> **Acceptance test.** Select a 31 January outbound arriving 1 February. Keep it visible while browsing February. Flag returns leaving before arrival and distinguish separately observed legs from a confirmed pair. Show the cabin on the longest segment before opening the drawer. A short business feeder must not disguise a long economy flight. With keyboard alone, move between months, open details, press Escape and recover focus on the original date. Give each day a spoken date, direction and availability summary.
<!-- REVIEW END -->

## 4. Data Model, API Contract & Pipeline

### SQLite Schema ([schema.ts](../src/db/schema.ts), [repository.ts](../src/db/repository.ts))
- **`requests`**: Stores search parameters (`engine`, `partners`, `fromCity`, `toCity`, `departDate`, `returnDate`, `cabin`, `quantity`) and JSON pointers (`assets`) to saved gzipped HTML/JSON/screenshot files on disk. Indexed on `(engine, fromCity, toCity, departDate)`.
- **`awards`**: Stores consolidated itinerary-level awards linked via `requestId REFERENCES requests(id) ON DELETE CASCADE` (`partner`, `fromCity`, `toCity`, `date`, `cabin`, `mixed`, `duration`, `stops`, `quantity`, `mileage`, `fees`, space-delimited `fares` tokens such as `CS+` / `FS@`). Indexed on `(fromCity, toCity, date)`, `(engine, date)`, and `(requestId)`.
- **`segments`**: Stores ordered flight legs linked via `awardId REFERENCES awards(id) ON DELETE CASCADE` (`position`, `airline`, `flight`, `aircraft`, `fromCity`, `toCity`, `date`, `departure`, `arrival`, `duration`, `nextConnection`, `cabin`, `stops`, `lagDays`, `bookingCode`). Indexed on `(awardId, position)`.
- **Query Performance:** `searchAwards()` fetches matching awards and batch-loads all segments in a single `IN (...)` query, eliminating legacy N+1 lookups.

<!-- REVIEW START -->
> **Review 03 · Master + plan · Preserve offer-level evidence before freezing the schema.** NH copies the requested party size (`src/engines/nh/parser.js:101–106`). CX distinguishes a waitlist from the minimum numeric inventory across legs (`src/engines/cx/parser.js:190–217`). The legacy model also carries `exact` (`src/Award.js:12–16`). Storing only quantity loses this distinction.
>
> Keep the itinerary key for grouping. Store individual offers under the request and itinerary with program, leg direction, fare, segment cabins, status, requested passengers, known seat count or lower bound, mileage, cash currency and pricing basis. Keep unknown values null. A two-person search that succeeds supports “at least two” unless the source gives an exact count.
>
> **Acceptance test.** For one flight, give a saver fare one open seat and a different fare two waitlisted places. A search for two with waitlists hidden must return no open offer. Never combine the lowest price from one fare with the status or capacity of another.
<!-- REVIEW END -->

### REST API ([app.ts](../src/server/app.ts))
- `GET /api/health` — Liveness probe (`{ ok: true }`).
- `GET /api/config` — Public engine summaries (`NH`, `CX`), cabins, airlines (986), and aircraft (246).
- `GET /api/search` — Zod-validated query (`fromCity`, `toCity`, `startDate`, `endDate`, `direction`, `quantity`, CSV `cabin`, CSV `engine`, `limit <= 5000`) returning `AwardWithSegments[]`.
- `GET /api/stats` — Total requests/awards and per-`(engine, fromCity, toCity)` route summaries with min/max dates.

<!-- REVIEW START -->
> **Review 04 · Plan · A capped response can make the calendar misleading.** Client filters run after a maximum of 5,000 awards. If only row 5,001 matches the carrier filter, a user may see an empty month. Compute date summaries across all matching offers using the same filters as the drawer. Page details with a stable sort and unique tie-breaker. Until then, return a truncation flag and show “partial results” whenever more matches exist. Test the 5,001-row case and verify that month totals equal all detail pages combined.
>
> Expose coverage by date, direction and program. Distinguish unchecked, checked-empty, failed, stale and available. Route min/max dates cannot prove every day in between was searched. Include capture time and the most recent attempt status.
<!-- REVIEW END -->

### Engine, Auth & Ingestion Pipeline ([Engine.ts](../src/core/Engine.ts), [Searcher.ts](../src/core/Searcher.ts), [ingest.ts](../src/db/ingest.ts), [commands.ts](../src/cli/commands.ts))
1. **Authentication (`flightplan auth <engine>`):** Launches headed Playwright with persistent `userDataDir` (`.profiles/<engine>/<account>/`), allowing the user to complete login/2FA/OTP once and reuse cookies/storage on subsequent runs.
2. **Search (`flightplan search`):** Validates date windows, applies rate-limiting (`THROTTLING_PROFILES`), skips already-cached queries unless `--force`, captures gzipped HTML/JSON + screenshots to `data/`, and records the request row.
3. **Offline Parse (`flightplan parse`):** Reads saved assets from disk via `Results.fromJSON()`, runs the engine's `Parser`, deduplicates flights, consolidates fare tokens per `(flightKey, cabin)`, and atomically replaces awards/segments per `requestId`.
4. **Maintenance (`flightplan stats`, `flightplan cleanup`, `flightplan server`).**

---

<!-- REVIEW START -->
> **Review 05 · Master + plan · Protect the last good observation.** `bin/cli-parse.js:47–67` removes prior awards before loading and validating the saved response. Verify the proposed replacement survives a corrupt capture, an unexpected login page and an insert failure halfway through segment writes. Validate first, then replace in one transaction. A failed refresh should retain the previous observation with its original timestamp and a visible warning. A valid newer empty result must supersede older availability.
>
> Key freshness by program, account scope where relevant, partner setting, airports, both travel dates, cabin and party size. Select the latest successful observation for that scope before filtering offers. Reimporting the same capture should not inflate counts or refresh its age. Track capture time separately from parse time and record parser version.
<!-- REVIEW END -->

## 5. Milestone Roadmap & Current Status

| Milestone | Scope & Deliverables | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **M0 — Repo Prep & Tracker** | Branch `revamp`, `.gitignore` hygiene (`.profiles/`, `/data/`, `/db/`, `config/accounts.*`), [REVAMP_PLAN.md](../REVAMP_PLAN.md), removal of legacy JS/test files on `revamp`. | **Done** (`aa578b2`) | Clean git history; `master` untouched. |
| **M1 — Runtime, DB & API** | TS/ESM setup, `node:sqlite` schema + `FlightplanDb`, Express 5 + Zod API, NH/CX seed script (`scripts/seed-dev-db.ts`). | **Done** (`aa578b2`) | `tests/db.test.ts` (3), `tests/server.test.ts` (6). |
| **M2 — Multi-Month Grid UI** | Vite 8 + React 19 + Tailwind v4 SPA (`SearchBar`, `LegendBar`, `MultiMonthGrid`, `AwardDetailDrawer`, `useSearchSettings`). | **Done** (`e1f50ec`) | `client/tests/calendar.test.ts` (2), `client/tests/filters.test.ts` (5), `typecheck:client` passing. |
| **M3 — Core Engine & CLI** | Domain models (`Query`, `Segment`, `Flight`, `Award`, `Results`, `Config`), Playwright `Engine`/`Searcher` with XHR helpers, CLI (`auth`, `search`, `parse`, `stats`, `cleanup`, `server`), `MOCK` engine. | **Done** (`7a46f28`) | `tests/core.models.test.ts` (4), `tests/pipeline.test.ts` (1). |
| **M4 — Reference Data Pipeline** | `scripts/update-data.ts`, generated `airports.json` / `airlines.json` / `aircraft.json` / `meta.json`, 2026 overrides, `DataStore`. | **Done** (`2e34265`) | `tests/data.test.ts` (5); root & client `tsc --noEmit` passing. |
| **M5 — NH (ANA Mileage Club)** | **5A:** Recon + anonymized fixture capture (`tests/fixtures/nh/`). **5B:** `NHSearcher` & `NHParser` + offline fixture tests + live verification. | **Pending / Deferred** | Placeholder engine only ([src/engines/nh/index.ts](../src/engines/nh/index.ts)). Initial live recon hit Akamai/ANA `/en/us/error/` redirects; live connection attempts deferred. |
| **M6 — CX (Cathay / Asia Miles)** | **6A:** Recon + anonymized fixture capture (`tests/fixtures/cx/`). **6B:** `CXSearcher` & `CXParser` + offline fixture tests + live verification. | **Pending** | Placeholder engine only ([src/engines/cx/index.ts](../src/engines/cx/index.ts)). |

**Current Verified Baseline:** 26 automated tests (19 backend + 7 client); `tsc --noEmit` clean on both root and `client/`.

---

<!-- REVIEW START -->
> **Review 06 · Master · Add regression cases before porting either parser.** At `src/engines/nh/parser.js:123–126`, the substring test for “available” also matches “unavailable” and “not available”. Match normalized known statuses explicitly. Test open, waitlisted, unavailable, blank, unknown language and unexpected page structure. Unknown content must never produce open inventory. For CX, test missing segment status, mixed availability and a partner waitlist using `src/engines/cx/parser.js:190–217` as historical examples. Verify current meanings against authorized fixtures.
>
> **Plan · Evidence for each milestone.** For each carrier, run a sanitized fixture through import, parse, storage, API and calendar. Assert exact dates, segment order, program, cabin and status. Repeat the import, compare counts and retain a CI result tied to the reviewed commit. Keep offline correctness and live connectivity as separate sign-offs.
<!-- REVIEW END -->

## 6. Known Gaps, Risks & Audit Focus Areas

The following concrete technical gaps and operational risks are flagged upfront for external audit review:

### A. Anti-Bot / WAF & Carrier Connectivity (Highest Risk)
1. **ANA Akamai Bot Manager Rejection:** During initial interactive recon on `www.ana.co.jp` / `aswbe-i.ana.co.jp`, Playwright-launched Chromium triggered active Akamai telemetry endpoints and was redirected to `https://www.ana.co.jp/en/us/error/` (*"The requested service is temporarily unavailable"*). Live connectivity testing is currently deferred.
2. **Strategy Decision Needed for M5/M6:** Should the project:
   - Keep **offline HAR / saved-response import** as a first-class ingestion mode so `NHParser` / `CXParser` and the Multi-Month Grid remain usable even when automated browser sessions are rejected by carrier WAFs?
   - Evaluate standard user-installed Chrome (`channel: 'chrome'`) / manual-assist search modes vs. fully unattended Playwright scraping, while strictly respecting carrier access controls and Terms of Service?

<!-- REVIEW START -->
> **Review 07 · Plan · Make authorized manual import a primary path.** Prefer a single saved response with minimal search metadata. Accept a HAR only when permitted and needed. Extract expected response bodies locally, discard unrelated entries, never replay captured requests and never place raw archives in fixtures. Stop on access challenges. An error redirect alone does not establish its cause. If capture is unavailable, use synthetic fixtures and label live support unverified.
<!-- REVIEW END -->

### B. Backend & CLI Implementation Gaps
3. **Roundtrip Date Bug in CLI `search`:** In [commands.ts](../src/cli/commands.ts#L138), non-oneway searches currently assign `const returnDate = opts.oneway ? null : departDate` (same-day return). Roundtrip scraping requires a configurable return offset (e.g., `--trip-days` / `--return-date` aligned with `EngineConfig.tripMinDays`) before M5B/M6B.
4. **No Age-Based Cache Expiry in `cleanup`:** Legacy `cleanup -m P2M` (prune stale requests older than a duration) is not yet implemented; only orphaned file/request cleanup exists today.
5. **No Database Schema Versioning:** [schema.ts](../src/db/schema.ts) uses `CREATE TABLE IF NOT EXISTS` without `PRAGMA user_version` or migration tracking.
6. **Unchunked SQL `IN (...)` Clause:** [repository.ts](../src/db/repository.ts#L196-L202) binds all matched `awardIds` in one `IN` clause; safe with typical UI queries (`limit <= 5000`), but unbounded queries on large databases could hit SQLite's variable limit.
7. **Config Duplication:** [catalog.ts](../src/config/catalog.ts) still defines a static `ENGINES` array even though `/api/config` reads dynamically from `listEngineModules()`.

<!-- REVIEW START -->
> **Review 08 · Plan · Schedule these changes before real data accumulates.**
>
> 1. Require exactly one return rule for a roundtrip. Reject conflicting flags, a return before departure, and dates outside carrier limits. For ranges, compute each return using local calendar days. Test month-end, leap day and a final outbound whose return exceeds the booking window. Legacy `bin/cli-search.js:168–208` includes reverse searches at the boundary. Decide explicitly whether to retain them.
> 2. Add schema versioning now. Identify existing unversioned layouts before upgrading. Test a fresh database, a populated upgrade, rollback after failure and rejection of a newer unsupported version. Keep a backup. The legacy conversion prompt at `shared/db.js:41` warns of data loss.
> 3. Separate refresh TTL from deletion policy. Expiry permits a fresh search. Cleanup should preview affected requests and assets, preserve shared files and tolerate an interrupted run. Test a fresh empty result and an expired positive result.
> 4. Keep batch loading. The legacy server queries each award separately (`bin/cli-server.js:102–105`). Bound internal callers too, chunk IDs and explicitly order segments by position. Measure latency with a large fixture while a second client checks health before deciding whether synchronous reads need a worker.
<!-- REVIEW END -->

### C. Multi-Month Grid UI Polish & Scalability Gaps
8. **Hardcoded Fallback Dates:** [useSearchSettings.ts](../client/src/hooks/useSearchSettings.ts#L10-L11) defaults to `2027-01-01`..`2027-03-31` when the database is empty; this should compute dynamically relative to the current date.
9. **Silent 13-Month Cap:** [calendar.ts](../client/src/lib/calendar.ts#L9) truncates ranges exceeding `MAX_MONTHS = 13` without displaying a user-facing notice.
10. **Program Pill Styling & Multi-Engine Scaling:** [MultiMonthGrid.tsx](../client/src/components/MultiMonthGrid.tsx#L18-L30) and [LegendBar.tsx](../client/src/components/LegendBar.tsx#L19-L26) hardcode `NH`/`CX` colors and cap visible per-day pills at 2 (`+N more`); scaling beyond 2 engines will need a data-driven color map and compact overflow/filter ergonomics.
11. **Production Static Serving:** Express ([app.ts](../src/server/app.ts)) currently serves `/api/*` only (dev relies on Vite's `/api` proxy); production builds need optional static serving of `client/dist/` or documented reverse-proxy deployment.

<!-- REVIEW START -->
> **Review 09 · Plan · Make range limits visible.** Derive defaults from the selected route’s recent coverage, falling back to the current month when empty. Validate persisted settings against the current engine registry. Show the actual date range and a next-window control for month 14. Test a route with a gap in its coverage. Generate labels and colors from one registry with a readable fallback for unknown programs. Defer a mileage heatmap until pricing units and passenger basis are comparable.
<!-- REVIEW END -->

### D. Security, Privacy & Governance
12. **PII Redaction for Fixtures:** Raw captures (`data/`) and browser profiles (`.profiles/`) are gitignored, but committed fixtures in M5A/M6A must pass automated redaction checks (frequent-flyer IDs, passenger names, emails, session cookies/tokens).
13. **Documentation & CI:** [README.md](../README.md) still documents legacy v0.3.51; no GitHub Actions CI pipeline is configured yet for automated `typecheck` + `vitest` + `build`.

---

<!-- REVIEW START -->
> **Review 10 · Plan · Separate private captures from distributable tests.** Keep profiles, raw captures, screenshots and databases outside the public web root. Bind the local API to loopback by default. Serve only built client assets if static hosting is enabled. Keep private route history out of shared logs. Document how to remove a saved session and its captures.
>
> Build test fixtures from an allowlist of required fields. Replace identifiers consistently across linked records. Check decoded bodies, URLs, headers and screenshots before committing. Reject unrecognized binary attachments. Add a synthetic personal-data marker to a negative CI test and verify it blocks the fixture without printing the marker.
<!-- REVIEW END -->

## 7. Questions for External Audit

1. **Architecture & UI:** Does the **Multi-Month Calendar Grid + Detail Drawer** design satisfy all analytical workflows previously served by the radial chart (especially multi-month roundtrip pairing and mixed-cabin inspection), or should we add enhancements (e.g., outbound/return split view, price/mileage heatmap shading, or keyboard date navigation)?
2. **Data Acquisition Strategy:** Given strict WAF/bot protection on `NH` (and likely `CX`), should the revamp elevate **manual-session / HAR import** into a primary, supported ingestion path alongside interactive Playwright automation?
3. **Database & API Readiness:** Are the current SQLite schema, deduplication rules (`(flightKey, cabin)`), and read-only Express API sufficient for long-term multi-carrier growth, or should schema migrations, request staleness TTLs, and carrier-agnostic UI theming be prioritized before M5/M6?

<!-- REVIEW START -->
> **External review · Answers to the three questions**
>
> 1. **Grid — Keep it.** Add pinned outbound selection, return compatibility, mixed-cabin detail and keyboard navigation first. Test cross-month pairing before declaring feature parity.
> 2. **Acquisition — Yes.** Support authorized offline imports from M5A onward. Make the first deliverable a reproducible NH import that needs no live session. Apply the same test suite to CX.
> 3. **Storage and API — Keep SQLite and the read-only API.** Before M5B, prioritize migrations, offer-level status and quantity, freshness and complete calendar coverage. Use one engine registry before M6. Additional visual themes can wait.
>
> **Remaining verification.** Review the revamp snapshot at `2e34265` or a documented successor, reproduce the reported baseline and run the cases above before marking implementation findings closed.
<!-- REVIEW END -->

