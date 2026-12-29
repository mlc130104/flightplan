# Flightplan 2026 — Airline Recon, Multi-Airport & OTA UX Audit Notes

This document preserves our empirical 2026 live-session reconnaissance findings, 2020-vs-2026 airline engine diffs, multi-airport/metro resolution rules, and `/grill-me` OTA architecture decisions for future audits and forthcoming airline integrations.

> **Privacy & Sanitization Invariant:** Zero member names, emails, loyalty numbers, cookies, JWTs, or anti-bot tokens are stored in this document or anywhere in the repository.

---

## 1. Airline Engine Reconnaissance & 2020 → 2026 Architecture Matrix

| Program | Status | `loginRequired` | Auth & Session Mechanism | Search & Data Transport | Pricing, Taxes & Inventory | Anti-Bot & Safe Burst Ceiling |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **NH** (ANA Mileage Club, `nh@2.0`) | Implemented | `true` | Persistent Chrome profile (`.profiles/nh/default`) on dynamic `/rei*/` | Form UI automation + DOM card parser + client-side award radio pricing + `±1d` arrow `modify()` | Selected cabin per search; `JPY`/`HKD` taxes; open vs waitlisted (`exact: false`) | reCAPTCHA DOM interstitial; **`5` queries / 20m** (`30–45s` pace) |
| **CX** (Cathay, `cx@2.0`) | Implemented | `true` | Persistent Chrome profile (`.profiles/cx/default`); MPO/IBE refresh cookies | Direct `IBEFacade` GET -> `window.pageBom` JSON (`CALENDAR` + `SCHEDULE_DRIVEN`) + `milesInfo/v2.0` + `li.date-card` `upsell` `modify()` | Multi-cabin in 1 query; `HKD` taxes; exact segment LSA seat counts (`E`/`R` max, non-summed) + CX-metal waitlists | Akamai + Imperva/Incapsula + Queue-IT; **`20` total requests / 20m** (`<= 18` `upsell` steps per `TAB_ID`, `12–20s` pace) |
| **AS** (Atmos™ Rewards, `as@2.0`) | Implemented | `false` (verified anonymous) | Optional (`getloginstatus` non-blocking; starts `'ready'` anonymously) | Deterministic SvelteKit 2 GET `/search/results?...&ShoppingMethod=onlineaward&locale=en-us` -> SSR `__sveltekit_*.resolve(...)` + `__data.json` (`devalue` NDJSON) `modify()` + `POST /search/api/shoulderDates` (31d calendar) | Multi-cabin `solutions` in 1 query (`atmosPoints`, `USD` `grandTotal`, exact `seatsRemaining <= 6`, `fareSegmentMapping` cabins) | HUMAN Security (`/_fs-ch-*`, `_fs_cd_cp_*`) + Fastly + F5 `TS01*`; **`18` queries / 20m** (`<= 14` ribbon steps, `15–25s` pace) |
| **AV** (Avianca LifeMiles, `av@2.0`) | Implemented | `true` | Keycloak OIDC (`sso.lifemiles.com`, `azp: "lm-prd"`) with **300s (5m) RS256 Access JWT TTL** auto-refreshed via `rfhtkn` | Drive `/fly/find` or `/air-redemption` `Edit` DOM + passively intercept `par-header-private` -> `find-flight-private` JSON (`tripsList` + `flightsDetail[]`, `null` when sold out) | Multi-cabin `products[]`; per-pax `totalMiles` & `USD` `usdTaxValue` (verified at `passengers: 2`); exact `remainingSeats`; **filter public `AP/ST/SR/DY` vs gated `AD/SD/DD/RD` (*lifemiles+*)** | Akamai Bot Manager + Sift + Dynatrace; sold-out dates auto-fire 4 `±2d` XHRs (never click `View more dates` on available 1-day searches); **`10` queries / 20m** (`30–45s` pace) |
| **BA** (British Airways Club, `ba@2.0`) | Implemented | `true` | Migrated to **Auth0 + NextGen `/nx/b/`** (`token`, `refreshtoken`, `execTier`, `isNX`, `_bcnctkn`) bridged into `/travel/redeem/execclub/_gf/<locale>` | `#plan_redeem_trip` (`label[for="oneWay"]`, `ul#destChoices > li[id="<CODE>"]`) -> **2-hop POST** (`REDEEMINTERSTITIAL` -> `#flt_selection_form`) + `form#TabSelection` 7d ribbon `modify()` | **3-cabin sliding window** (`#hdnCbnCde` = `MWC` for Economy, `WCF` for First); `.message-number-of-seats` (`1 LEFT`, `7 LEFT`); sequential `POST .../device-all` (`#priceDetails` Avios + cash RFS fee quote with rotating `data-formtoken`) | Akamai Bot Manager v2/v3 + Quantum Metric + Datadog RUM; deduplicate `/device-all` quote clicks by `(carrierChain, routePair, isOffPeak, cabin)` (~3–6 clicks max); **`10` queries / 20m** (`20–35s` pace) |

### Key Engine Pitfalls Caught During Live Recon
1. **AS RBD vs. Cabin Trap (`PR` `"F"` Economy):** Philippine Airlines uses RBD `"F"` (`fareBasisCode: "PRF0O25M"`) for *Fiesta Economy* (`cabin: "COACH"`). `ASParser` derives segment cabins strictly from `fareSegmentMapping[i].cabin ?? cabins[i]`, never from `bookingCode`.
2. **AS `stopoverDuration` vs. Technical Stops:** `seg.stopoverDuration` in AS JSON is the connection layover in minutes (e.g. `305` for `5h 5m` in `MNL`), not an intra-segment technical stop. Mapping it to `Segment.stops` would double-count stops.
3. **AV *lifemiles+* Subscription Pricing Matrix (`AP/ST/SR/DY` vs `AD/SD/DD/RD`):** `find-flight-private` uses `AP`/`AD` only on partner flights; Avianca own-metal uses `ST`/`SD` (static saver), `SR`/`RD` (static regular), and `DY`/`DD` (dynamic), plus branded bundles (`title: "S" | "M" | "L" | "XL" | "XXL"`). Filtering `pricingType === "AP"` would drop 100% of Avianca own-metal flights! Future `AVParser` must exclude gated subscription fares via `p.pricingType.endsWith("D") || /lifemiles\+|42Plan/i.test(p.detailByDiscount || p.rdmDiscounts)` and pick the lowest public bundle per cabin.
4. **AV Connecting `flightsDetail[]`, 2-Adult Scaling & Sold-Out `tripsList: null` (Live-Verified Dec 27):**
   - Multi-segment departure/arrival dates (including overnight `+1d`, e.g. `2027-01-20 23:00 -> 2027-01-21 04:30`) and marketing/operating carriers live in `trip.flightsDetail[i]`, joined to `product.flights[i]` (`eqp`, `cabCode`, `class`, `remainingSeats`).
   - Verified at `passengers: 2`: `product.totalMiles` (`"16490"` / `"40310"`) and `product.usdTaxValue` (`"138.19"` / `"147.19"`) remain strictly **per-passenger**, while `totalMilesAllPaxes` and `totalTaxesUsd` multiply by party size (`× 2`).
   - On sold-out dates, `status` is `"success"` with **`tripsList: null`** (not `[]`), and the SPA automatically fires 4 adjacent `±2d` `find-flight-private` requests.
5. **BA Auth Header Gotcha, 2-Hop POST, 3-Cabin Window & `/device-all` Token Rotation (Live-Verified Dec 27):**
   - **False Logged-Out Header Link:** Redirecting from `/nx/b/` to `/travel/redeem/execclub/_gf/en_hk?...&gettoken=true` can still render a `"Log in"` header link even when `token` / `refreshtoken` / `execTier` / `isNX` cookies are active and `#submitBtn` succeeds. `BASearcher.isLoggedIn()` must check auth cookies alongside DOM links.
   - **Two-Hop POST Interstitial:** `#submitBtn` loads an intermediate spinner POST (`REDEEMINTERSTITIAL`) that auto-submits a second POST returning `"Step one. Choose the dates and times of your flights."` (`#flt_selection_form`).
   - **3-Cabin Sliding Window (`#hdnCbnCde`) & Mixed-Cabin Labels:** Searching `CabinCode=M` returns 3 columns (`MWC`: Economy, Premium Economy, Business); `First` (`F`) requires `CabinCode=F` (`WCF`). Per-segment cabin names live in `.cabinName span[data-cabin="M"|"W"|"C"|"F"]` (catching short-haul `"Euro Traveller"` / `"Economy"` legs inside long-haul `"Premium Economy"` / `"Business"` itineraries), and exact RBDs for all segments are concatenated in `input.cabinSelector[value]` (e.g. `BA0302X...AA0043T...`).
   - **Sequential `/device-all` Quote & `data-formtoken` Rotation:** SSR HTML omits Avios/cash amounts; clicking a `.seats-available` button posts `POST .../device-all` (`eIdSB=100004`), populating `#priceDetails .totalPriceAviosTxt` (e.g. `"88000 Avios + 5,827.74 HKD"` total for party size) and rotating `data-formtoken`. Quote clicks must run sequentially for at most 1 representative flight per `(carrierChain, airportPair, isOffPeak, cabin)` group (~3–6 clicks max).

---

## 2. Multi-Airport / Same-City Problem & Mandatory Recon Rules

Different loyalty programs handle multi-airport metropolitan cities (`Tokyo`, `London`, `New York`, `Shanghai`, `Taipei`, `Seoul`, `Osaka`, `SF Bay Area`) in fundamentally incompatible ways:

### 2.1 Empirical Behavior Observed Across Programs
1. **AS (Atmos™ Rewards):**
   - `GET /search/results?O=HKG&D=TYO` expanded server-side in 1 request, returning both `HND` and `NRT` rows.
   - Exposes `GET /search/api/citySearch/getAllAirports`, which includes standard IATA city umbrellas (`TYO`, `NYC`, `LON`) **plus proprietary US co-terminal codes** (`QSF` = `SFO/OAK/SJC`, `QLA` = `LAX/BUR/SNA/ONT`, `QMI` = `MIA/FLL/PBI`) unrecognized by non-US airlines.
2. **CX (Cathay `IBEFacade`):**
   - Live-verified `DESTINATION[1]=TYO` in `IBEFacade` succeeded and returned physical airport segments (`NRT`/`HND`) via `CXLocation` (`type: "C"` City, `"A"` Airport, `"T"` Terminal).
   - **Two traps:** (a) Searching 5-airport `LON` can dilute Amadeus's per-bound connecting itinerary cap with `LGW`/`LCY` short-haul combinations; (b) **IATA Airport/City Code Collisions (`SHA`, `TPE`, `BKK`)**: `SHA` is Shanghai Hongqiao Airport (`PVG` is Pudong) and `TPE` is Taipei Taoyuan Airport (`TSA` is Songshan). Passing `SHA` to an airport-expecting endpoint searches **Hongqiao only** and silently drops 100% of Pudong (`PVG`) flights!
3. **NH (ANA) & BA (British Airways) DOM Typeaheads:**
   - **NH** live-verified `TYO` (`Tokyo (All)` returning both `HND` and `NRT`) via `#suggest_<CODE>`.
   - **BA** (`GET /dwr/exec/locationHelper.getMatchedLocationsIncludingStates.dwr`) live-verified `LON`, `NYC`, and `TYO` (`ul#destChoices > li[role="option"][id="<UPPERCASE_CODE>"]`). A single `LON -> NYC` search expanded server-side across `LHR` & `LCY` to `JFK` & `EWR` (plus `CDG`/`DUB` connections). Note: BA case-highlights matched letters inside parentheses (e.g. `(Lon)` instead of `(LON)`), so `BASearcher` must match `li[id="${CODE}"]` directly and never fall back to case-sensitive `(LON)` text or blind `ArrowDown + Enter`.
4. **AV (Avianca LifeMiles):**
   - Live-verified on `TYO` and `NYC`: `/fly/find` and `/air-redemption` `Edit` render a **non-clickable static Metropolis header** (`Tokyo, Japan TYO`, `New York, United States NYC`) above individual clickable airport buttons (`button.waru-MetropolisAirportsDropdown_airportsDropdownButton` for `HND`/`NRT` and `EWR`/`JFK`/`LGA`). `AV`'s `supportedMetros` must be `{}` so `resolveLiveTargetsForEngine()` expands virtual metros to individual airports.

### 2.2 Locked-In Architecture Rule: Fuzzy City UI → Explicit Chips + Whitelist-Only `supportedMetros`
1. **Fuzzy City Matching Lives Strictly in Our Own GUI & SQLite Layer:**
   - Users can type city names or aliases (`"Shanghai"`, `"Taipei"`, `"Tokyo"`, `"London"`, `"Bay Area"`) in `MultiAirportChipInput`.
   - Selecting a multi-airport city preset inserts **explicit IATA airport chips** (e.g. `[PVG, SHA]`, `[TPE, TSA]`, `[HND, NRT]`), and SQLite queries `WHERE fromCity IN (...) AND toCity IN (...)` deterministically.
   - Colliding airport/city codes (`SHA`, `TPE`, `BKK`) are **never** treated as virtual metro umbrellas in `metros.ts`.
2. **Per-Engine Live Compression (`EngineConfig.supportedMetros`):**
   - Live scraping compresses multiple same-city airport chips into a single umbrella query **only** when that exact pure metro code is empirically live-verified in that engine's `supportedMetros` whitelist (starting with `TYO: ['HND', 'NRT']` on `CX`, `NH`, and `AS`).
   - If a user passes a virtual metro code (`TYO`, `LON`, etc.) to an engine whose `supportedMetros` does **not** include it (e.g. future `AV`), `resolveLiveTargetsForEngine()` **automatically expands it into individual airport queries** (`['HND', 'NRT']`).
   - DOM typeahead searchers (`NH`, future `BA`) must match exact `(${CODE})` / `#suggest_${CODE}` items and fail fast rather than falling back to blind `ArrowDown + Enter`.
3. **Mandatory Future Airline Recon Checklist Item:**
   - Every new airline exploration must record: (a) station catalog endpoint if present, (b) whether `TYO` and `LON` expand cleanly in 1 search, (c) whether DOM typeahead lists `(All Airports)` entries, and (d) whether bound result caps dilute multi-airport queries.

---

## 3. Milestone 7 & 8 OTA Product & Anti-Bot Decisions (`/grill-me` Audit Log)

1. **Physical Flight Grouping & Strict Per-Program Inventory Isolation:**
   - Flights are grouped by normalized physical segment chain / schedule (`GroupedFlightCard`), with a toggle to `By Program` (`ProgramFlightCard`).
   - **Strict Data Isolation:** Seat counts (`seatsKnown`, `seatsExact`), waitlist status, mixed-cabin flags, native points (`pts` / `mi` / `Avios`), native cash taxes (`USD`, `HKD`, `JPY`), and freshness timestamps are **never** copied or inferred across programs (due to bilateral partner quotas, married segments, POS, and capture-age differences). Missing cabins on a program render `Not available`.
2. **Cabin Ordering:**
   - Ordered **lowest → highest (`Economy → Prem. Economy → Business → First`)** left-to-right across search inputs, filter bars, and flight cards.
3. **Multi-O/D (`4×4` Cap) & One-Way `± Days` Flexibility:**
   - Up to **4 Origins** and **4 Destinations**; instant uncapped SQLite cache filtering; confirmation prompt when any program's live batch exceeds **15 `(route × date)` queries**.
   - Presets **`Exact (0d)`, `±1d`, `±2d`, `±3d`, `±7d`**. Default multi-day Flight List layout is **Sectioned by Day** (preventing date mix-ups) with a 1-click toggle to **Best Across Window** + clickable Date Window Strip day filter.
4. **6-Hour Delta-Only Live Fetch & Partial-Burst Pause (`Continue Remaining`):**
   - `Fetch Live` and CLI `flightplan search` share `src/core/defaults.ts` (`oneWay: true`, `partners: true`, `cabin: 'economy'`, `freshnessTtlHours: 6`), skipping `(engine, liveFrom, liveTo, date)` cells checked within the last **6 hours** by default (with an inline **Force Refresh** / `--force` override).
   - Tasks are prioritized closest to the anchor date on primary O/D pairs first, then sorted chronologically per route pair so `CX` `upsell`, `AS` `__data.json`, `BA` `TabSelection`, and `NH` `±1d` arrow `modify()` step sequentially.
   - If a batch exceeds an airline's remaining 20-minute burst budget (e.g. `NH` `5/20m`), excess cells are marked `paused_cooldown` for manual 1-click **Continue Remaining** after cooldown — never firing unattended background scrapes 20 minutes later.
5. **SQLite Redemption Scratchpad (Single Shared List, Slide-Over + Dockable):**
   - Stored in SQLite (`scratchpad_items`, schema v3) so remote and desktop sessions share one pinboard without multi-trip clutter.
   - Slide-over drawer by default (preserving horizontal width for 4-cabin cards) with a **`Dock Side-by-Side`** toggle on wide monitors.
   - Supports `Primary` vs `Backup` leg roles, strictly native per-program points & fee totals (`× pax`), chronological open-jaw & stay-duration badges, live status sync (`Confirmed`, `Changed`, `Gone on last check` without auto-deleting sold-out pins), 1-click **`↻ Re-check Live`**, and **`Copy Markdown`** export.
6. **Native Chrome CDP Sign-In & Byte-Identical Export/Import (`Milestone 10`):**
   - **Native Chrome CDP (`src/core/nativeBrowser.ts`):** Playwright's `launchPersistentContext()` injected `--no-sandbox` / automation flags that triggered Akamai `ERR_HTTP2_PROTOCOL_ERROR` on Cathay `sign-in.html`. `Engine` now spawns the user's native Chrome/Edge binary directly on an ephemeral loopback CDP port with clean profile flags, connects via `chromium.connectOverCDP()`, and flushes cookies cleanly via CDP `Browser.close`.
   - **Byte-Identical CLI & GUI Transfer (`src/core/bundleTransfer.ts`, `src/core/offlineImport.ts`):** `flightplan export` / `import` and `/api/transfer/*` (`ImportExportModal`) share the same serializer and importer: default Full-DB portable JSON (`flightplan-bundle/v1`, zero PII/cookies/paths, transactional idempotent merge), 22-column long-format CSV (1 row per `flight × cabin offer`), optional `.gz`, plus auto-detected raw airline `.har`/`.json`/`.html` capture imports.
   - **Mobile O(1) Header & Custom Program Order:** `TopAccountBar` stays a fixed 52px single row on mobile via a Programs Hub sheet/popover, housing `Import / Export` and `↑` / `↓` program ordering (`localStorage`) that controls Programs Hub, `OtaSearchBar` strip, live search execution order, and multi-program `GroupedFlightCard` display order.
