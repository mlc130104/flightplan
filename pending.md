# Pending Tasks & Model Handoff Specification (`revamp` Branch)

> **Purpose:** Self-contained engineering handoff spec for coding agents/models continuing `flightplan-tool-revamp` after Milestones 0–4.5, 5A, and 6A and live December 2026 website reconnaissance of **ANA (`NH`)** and **Cathay Pacific (`CX`)**.
>
> **Strict Privacy Note:** All examples below are sanitized/redacted. **NEVER** commit member names, AMC/Asia Miles numbers, cookies, `Authorization` headers, `rdtk`/`rand`, `TAB_ID`/`ENC`, `DDS_CONTEXT`, or files under `/ref/`, `/data/`, `/db/`, or `/.profiles/`.

---

## 0. Baseline & Global Rules for Receiving Models

- **Git Baseline:**
  - Branch: `revamp`
  - Pushed HEAD on `origin/revamp`: `b870441` (`Milestone 5A & 6A: NHParser, CXParser, fixtures, and offline tests`)
  - Local commit ahead by 1: `e615577` (`ci: bump actions/checkout and actions/setup-node to v6 for Node 24` — rejected by GitHub OAuth token lacking `workflow` scope; see **T0.1**).
- **Stack & Code Conventions:**
  - Runtime: Node.js `>=24.0.0`, TypeScript ESM (`"type": "module"` — use `.js` extensions on relative imports).
  - Database: Built-in `node:sqlite` (`DatabaseSync`), schema `user_version = 2` with `offers` table (`mileageCost`, `fees`, `pricingBasis`, `exact`, `quantity`, `waitlisted`).
  - Browser automation: Playwright persistent context (`Engine` + `Searcher` in `src/core/`).
  - Windows PowerShell 5.1 note: invoke `npm.cmd` if PowerShell execution policy blocks `npm.ps1`.
- **Mandatory Verification Gate (Must Pass Before Finishing Any Task):**
  ```powershell
  npm run typecheck
  npm run typecheck:client
  npm test
  npm run test:client
  npm run check:fixtures
  npm run build
  npm run build:client
  ```
- **Hard Anti-Bot & Safety Rules (Live Searchers):**
  - Never attempt to solve, click through, or bypass CAPTCHAs, WAF blocks, or Queue-IT waiting rooms.
  - Stay strictly on Step 1 Flight Search / Availability results—never advance to Passenger Details, Seat Selection, Hold, or Payment.
  - Bump `parserVersion` in `src/engines/cx/index.ts` (`cx@1.0` -> `cx@2.0`) and `src/engines/nh/index.ts` (`nh@1.0` -> `nh@2.0`) when upgrading parsers to 2026 schemas so DB freshness/re-parse tracking distinguishes old vs. new parses.

---

## Track 0 — Housekeeping & Shared Core Prerequisites

### T0.1 — Land CI Node 24 Actions Update (Manual / `workflow`-scoped PAT)
- **File:** `.github/workflows/ci.yml` (lines 17–18)
- **Status:** Committed locally as `e615577`, not yet on `origin/revamp` due to missing GitHub `workflow` scope.
- **Change:**
  ```yaml
  - uses: actions/checkout@v6
  - uses: actions/setup-node@v6
  ```
- **Action:** Push `e615577` with a `workflow`-scoped token OR apply those two lines in the GitHub Web UI and sync `revamp`.

### T0.2 — Extend `Searcher.checkResponse()` for `429` and `503`
- **Files:** `src/core/Searcher.ts` (lines 135–146), unit tests in `tests/`
- **Problem:** `Searcher.checkResponse()` currently triggers `this.engine._triggerCooldown()` and throws `BlockedAccessError` **only** on HTTP `403`. Both ANA (Akamai) and Cathay (Akamai + Imperva + API Gateway) use `429` (rate limit) and `503` (WAF/maintenance/queue) as block signals.
- **Requirement:**
  - Treat `403`, `429`, and `503` as block/throttle signals calling `this.engine._triggerCooldown()` and throwing `BlockedAccessError` (or `BotDetectedError` where appropriate).
  - Add unit test coverage verifying `403`, `429`, and `503` trigger cooldown and throw `BlockedAccessError`, while `200`/`304` pass cleanly.

---

## Track 1 — Milestone 6B: CX (Cathay / Asia Miles) Engine *(Recommended First)*

> **Why CX first:** Live browsing completed **9/9 diverse checks cleanly with zero bot blocks** at `>=12s` pacing. Cathay returns multi-cabin availability + exact seat counts (`lsa`) + 7-day calendar + partner flights in one structured JSON response (`window.pageBom`).

### T1.1 — Upgrade `CXParser` for Live 2026 Dual-Mode `pageBom` + `milesInfo/v2.0`
- **File:** `src/engines/cx/parser.ts`
- **Critical Live Discoveries & Required Fixes:**
  1. **Direct JS Object vs. Double-Encoded String:** In 2026 SSR on `book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability`, `window.pageBom` is a direct JS object `{ dictionaries, modelObject }`. Keep existing `extractPageBoms()` support for both string and object.
  2. **CRITICAL BUG — `CALENDAR` Mode Drops 100% of Available Flights (`parser.ts:126-136, 293-297, 433-474`):**
     - When award seats ARE available, `modelObject.step === 'CALENDAR'` and **`segment.cabins` DOES NOT EXIST** on `upsell.bounds[*].flights[*].segments[*]`.
     - Current `computeCabinAvailability()` reads only `segment.cabins`, returns an empty map, and silently drops every available flight!
     - **Required `CALENDAR` mode parsing:**
       - Read `modelObject.availabilities.upsell.associations` and `modelObject.availabilities.upsell.recommendations`.
       - One-way association key shape: `"BUSSTD_6"` -> `{ recoId: 18, boundAssociations: [{ lsa: 6, flightId: 6, fareFamily: "BUSSTD" }] }`.
       - Return (`TRIPTYPE=R`, `bounds.length === 2`) association key shape: `"BUSSTD_3_ECOSTD_8"` -> `{ recoId: 48, boundAssociations: [{ lsa: 8, flightId: 3, fareFamily: "BUSSTD" }, { lsa: 9, flightId: 8, fareFamily: "ECOSTD" }] }`.
       - Map `fareFamily` prefix/tier: `ECO`/`PEY`/`BUS`/`FIR` -> `economy`/`premium`/`business`/`first`, suffix `STD`/`PT1`/`PT2`/`PT2A` -> `S`/`1`/`2`/`2`.
       - Extract **exact remaining seats** from `boundAssociation.lsa` (`1..9`, set `exact: true`, `quantity: lsa`).
       - Extract RBDs & waitlist flags from `upsell.recommendations[recoId].rbdsPerBound[boundIndex].segmentRBDs[segIndex]` (`{ code: 'X'|'U'|..., isWaitlisted: boolean }`).
       - Extract **taxes/fees** (currently hardcoded `fees: null` at `parser.ts:337`) from `upsell.recommendations[recoId].recommendationPrice`:
         - Per-passenger tax: `pricePerTravellerTypes.ADT.priceForOneTravellerOfThisType.totalTaxes.cashAmount` (`{ amount, currency }`, e.g., `682 HKD` when `quantity: 2` vs `1364 HKD` in `priceForAllTravellersOfThisType` / `price.totalTaxes`).
         - Format `fees` cleanly (e.g., `"682 HKD"` / currency + amount matching existing `Award` conventions) with `pricingBasis: 'per_passenger'`.
       - Note on multi-bound Return (`bounds.length === 2`): deduplicate per-bound `(flightId, fareFamily)` across paired outbound×inbound keys so each flight in `bound[0]` and `bound[1]` gets its exact `lsa`, waitlist flag, and fare without N×M duplication.
  3. **CRITICAL BUG — `SCHEDULE_DRIVEN` Mode Crashes on `status: 'C'` (`parser.ts:361-388`):**
     - When the requested cabin is full/unavailable (e.g. `HKG->LHR` Business/First, `HKG->SFO` First 2 Adults), `modelObject.step === 'SCHEDULE_DRIVEN'`, `associations`/`recommendations` are absent, and per-segment availability lives in `segments[*].cabins[code]`:
       - Observed codes: `R` (Economy), `N` (Premium Economy), `B` (Business), `F` (First) — e.g. `{ R: { code: 'R', status: '9' }, B: { code: 'B', status: 'C' }, N: { code: 'N', status: '3' } }`.
       - **`status: 'C'` (Closed)** currently throws `ParserError("Unrecognized CX cabin status: \"C\"")` at `parser.ts:387`. Map `'C'` -> `{ kind: 'unavailable' }`.
     - **Warning code `5003` (`parser.ts:183-189`):** When requested cabin is full, `isContainingErrors` is `false` and `modelObject.messages` contains `[{ source: 'BE', type: 'WARNING', code: '5003', text: 'The requested cabin class is full or not available in at least one of the options listed below. (5003)' }]`. Ensure warnings with `isContainingErrors: false` do NOT throw `ParserError` (still parse any other available cabins in `segments[*].cabins`, or return `[]` if none are bookable).
  4. **`milesInfo` Key Resolution (`parser.ts:313-323`):**
     - Live `POST https://api.cathaypacific.com/redibe/milesInfo/v2.0` returns keys in **two formats**:
       - 1-segment: `"HKG:LHR_CX_STD_BUS": 91000`, `"HKG:LHR_BA_STD_BUS": 93000`, `"HKG:SFO_CX_STD_PEY": ...`
       - Multi-segment: `"HKG:TPE:NRT_CX:CX_STD_ECO:ECO": 13000`, `"HKG:HEL:LHR_AY:AY_STD_BUS:BUS": 93000`, `"HKG:HND:LHR_CX:JL_STD_BUS:BUS": 120000` (colon-separated per-segment cabin codes!).
     - Also `pageBom.modelObject.milesInfoMap` maps route keys to flight indices (e.g., `"HKG:TPE:NRT_CX:CX_STD_BUS": "0_2,0_1,0_0"`).
     - Update mileage lookup to check: (a) `milesInfoMap` index lookup, (b) `prefix_CABIN` (1-seg), and (c) `prefix_CABIN:CABIN:...` (matching `segments.length`).
  5. **DO NOT CHANGE UTC Epoch Wall-Clock Interpretation (`parser.ts:267-288`):**
     - Verified live: Cathay encodes **local airport wall-clock time** as UTC epoch milliseconds (`CX524` `originDate: 1809220800000` = `01:20Z` = `01:20 HKG`; `CX872` `HKG->SFO` `destDayInd: -1` = `2027-05-04 01:10Z` -> `2027-05-03 22:40Z`). Keep `DateTime.fromMillis(ms, { zone: 'utc' })` and `daysBetween(depDate, arrDate)` (verified to produce `-1` and `+1` accurately).
     - Keep `resolveAirportCode` regex `/^(?:A|C|T[A-Z0-9]*)_([A-Z0-9]{3})$/` (`parser.ts:234`), which cleanly resolves `T1_HKG`, `T5_LHR`, `TI_SFO`, `A_HKG`, etc.

### T1.2 — Add Sanitized 2026 CX Fixtures & Expand Tests
- **Files:** `tests/fixtures/cx/`, `tests/cx.parser.test.ts`
- **Fixtures to Add (Synthetic, Allowlisted, Zero PII/Tokens):**
  1. `cx-calendar-multicabin-2026.json`: `step: "CALENDAR"` with `ECOSTD`/`PEYSTD`/`BUSSTD`, `upsell.associations[*].boundAssociations[0].lsa`, `upsell.recommendations`, `totalTaxes` (`HKD`), `milesInfo` (both 1-seg and 2-seg `:ECO`/`:BUS` keys), and `milesInfoMap`.
  2. `cx-calendar-return-2026.json`: `TRIPTYPE=R` (`bounds.length === 2`), paired association keys (`BUSSTD_3_ECOSTD_8`), and `quantity: 2` adult tax check (`priceForOneTravellerOfThisType` vs `priceForAllTravellersOfThisType`).
  3. `cx-calendar-partner-dateline-2026.json`: Oneworld mixed-carrier `BA1358 + CX216` (`LHR->MAN->HKG`, `destDayInd: 1`) + transpacific `CX872` (`HKG->SFO`, `TI_SFO`, `destDayInd: -1`).
  4. `cx-schedule-driven-closed-2026.json`: `step: "SCHEDULE_DRIVEN"` with `status: "C"` (Closed), `status: "9"`, `status: "N"`, `bookable: false` partner `BA032`, and `modelObject.messages` `WARNING 5003` (`isContainingErrors: false`).
- **Tests:** Verify exact seat counts (`lsa`), `exact: true`, per-pax `fees`, `mileageCost` (including multi-segment `:ECO`/`:BUS`), Return bound deduplication, `lagDays: -1` & `1`, `status: 'C'` -> unavailable (no throw), `WARNING 5003`, and E2E `import -> CXParser -> FlightplanDb -> /api/calendar`.
- **Gate:** `npm run check:fixtures` and `npm test` must pass.

### T1.3 — Implement `CXSearcher` + `isLoggedIn` + Sequential `modify()`
- **Files:** `src/engines/cx/searcher.ts` (new), `src/engines/cx/index.ts`
- **Config Updates (`src/engines/cx/index.ts`):**
  - Bump `parserVersion` to `'cx@2.0'`.
  - Change `throttling` from `THROTTLING_PROFILES.fast` (`5–20s`, `90 req/hr`) to `THROTTLING_PROFILES.normal` (`20–30s`, `60 req/hr`) or a custom conservative profile (`>=12–20s` jittered delay + max ~20-query burst cap per `TAB_ID` session, bounded `ENC` rotation).
  - Add `modifiable: ['departDate', 'returnDate']` so `Engine.tryModify()` invokes `CXSearcher.modify()` on date shifts!
  - Wire `createSearcher: (engine) => new CXSearcher(engine)`.
- **`isLoggedIn(page)` Implementation:**
  - Check logged-in DOM markers on `cathaypacific.com`: `.headerLg__profileContainer`, `.headerMdSm__memberPanelIc`, `button:has-text("Welcome,")` (and absence of `a.headerLg__signInLInk`), OR on `book.cathaypacific.com`: `img[alt="member icon"]` / `View Member Details`.
  - Supplement with cookie-name presence check (`page.context().cookies()`): `LoginCookie`, `MPO.REFRESH`, `SHARED.REFRESH`, `LOGIN.REFRESH`, `CXMPO_JSESSIONID`, `IBERED_JSESSIONID`.
- **`search(page, query, results)` Implementation:**
  - Map cabin (`economy -> Y`, `premium -> W`, `business -> C`, `first -> F`), trip type (`oneWay ? 'O' : 'R'`), dates (`YYYYMMDD`).
  - Attach a Playwright response listener BEFORE navigating to capture `POST https://api.cathaypacific.com/redibe/milesInfo/v2.0` JSON (`{ milesInfo, co2eInfo }`) and detect any `403`/`429`/`503` on `api.cathaypacific.com` or `book.cathaypacific.com`.
  - Navigate via `https://api.cathaypacific.com/redibe/IBEFacade` with query parameters:
    `ACTION=RED_AWARD_SEARCH`, `ENTRYPOINT=<searchURL>`, `ENTRYLANGUAGE=en`, `ENTRYCOUNTRY=HK`, `RETURNURL=<searchURL>`, `ERRORURL=<handlerURL>`, `LOGINURL=https://www.cathaypacific.com/cx/en_HK/sign-in.html`, `BRAND=CX`, `TRIPTYPE=O|R`, `CABINCLASS=Y|W|C|F`, `ADULT=<quantity>`, `CHILD=0`, `FLEXIBLEDATE=true`, `ORIGIN[1]`, `DESTINATION[1]`, `DEPARTUREDATE[1]` (plus `ORIGIN[2]`, `DESTINATION[2]`, `DEPARTUREDATE[2]` for Return), `isChecked=TRUE`.
    *(Ensure browser visited `redeem-flight-awards.html` at least once in session so cookies/referer/Akamai sensors are warm.)*
  - Wait for redirect to `book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability` and `window.pageBom` to be populated (plus settle window for `/redibe/milesInfo/v2.0`).
  - Extract `window.pageBom` via `page.evaluate()`, strip any PII / `DDS_CONTEXT` / `pageTicket` if present, and save `{ pageBom, milesInfo }` via `results.saveJSON('results', ...)`.
- **`modify(page, diff, query, lastQuery, results)` Implementation (Sequential Date-Strip Stepping):**
  - If currently on `book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability`, only `departDate` changed, and the target date exists in the visible 7-day date strip (`li.date-card`), click that date card (triggering `POST .../dyn/air/booking/upsell?TAB_ID=...` + `/redibe/milesInfo/v2.0`) instead of repeating `IBEFacade`.
  - Wait for `upsell` `200` + updated `window.pageBom` + `milesInfo/v2.0`, save `{ pageBom, milesInfo }`, and return `true`.
  - Track sequential query count per `TAB_ID` session; after ~18–20 sequential `upsell` calls (or if target date is not in the visible ribbon / route or pax changed), return `false` so `Engine` falls back cleanly (rotating session).
- **Immediate Bot/WAF/Auth Halt Checks:**
  - Inspect URL/DOM/response headers after every step: halt immediately (`BotDetectedError` / `BlockedAccessError` / `LoginFailedError`) on:
    - Queue-IT waiting room redirect (`queue-it` / `QueueIT`),
    - Imperva (`x-cdn: Imperva` + `403`/`429`/`503` or Incapsula challenge iframe),
    - Akamai Access Denied / CAPTCHA,
    - `sign-in.html` redirect or `window.pageBom?.modelObject?.step === 'Error'` / `isContainingErrors === true`.
- **Unit Tests:** Mock Playwright `Page` / route tests for `CXSearcher` covering `isLoggedIn`, `IBEFacade` URL construction (OW + Return), `milesInfo/v2.0` capture, `modify()` date-strip click + burst cap fallback, and halt triggers.

### T1.4 — Live CX End-to-End Verification (Optional / Requires Logged-In Profile)
- Run `npm run cli -- auth cx` (interactive headed sign-in) and 1–3 paced `flightplan search cx` runs (`HKG -> TYO`, `HKG <-> TPE`, plus 1 pure non-CX partner route like `TYO -> LAX` `JL`/`AA` or `HKG -> DOH` `QR` to confirm pure-partner `CALENDAR` parity).
- Verify results ingest cleanly into SQLite and render in `/api/calendar` and the Multi-Month Grid UI.

---

## Track 2 — Milestone 5B: NH (ANA Mileage Club) Engine

> **Why NH requires extra care:** Live browsing proved ANA shards across dynamic `/rei<2-digits><letter>/` prefixes (`rei21d`, `rei22e`, `rei21a`), completely replaced legacy 2020 HTML tables with single-cabin card DOM, uses client-side Award Type radios for partner awards, and triggers **Google reCAPTCHA v2 (`"Image authentication | ANA"`)** on fast or DOM-mutated submits (persistent across tabs once tripped).

### T2.1 — Upgrade `NHParser` for Live 2026 `rei*` Card DOM
- **File:** `src/engines/nh/parser.ts`
- **Critical Live Discoveries & Required Fixes:**
  1. **Card Layout Parser (`div.itinModeAvailabilityResult`):**
     - Current `parseHtml()` (`parser.ts:200-286`) requires legacy `tr.fareGroup th` + `tr.oneWayDisplayPlan` + `div.designTr` and throws `Unexpected NH HTML page structure: missing fareGroup table` on all 2026 ANA pages.
     - Add a 2026 `rei*` card-DOM parser branch (keeping legacy `tr.fareGroup` branch only if backwards-compatibility with 5A fixtures is desired, or migrating cleanly):
       - Detect Outbound (`div.selectItineraryOutbound` / `h3` `"Depart"`) and Inbound (`h3` `"Return"`) containers, plus `.itineraryDate em` (e.g., `"Jan 20"`).
       - Parse each `div.itinModeAvailabilityResult` card's `.timeSchedule` -> `.flightSchedule` segments:
         - Departure: `.airportDeparture`, `.timeDeparture` (ignore/strip `.terminalInfoDeparture` e.g. `"Terminal: 1"`).
         - Arrival: `.airportArrival span` (or `.airportArrival`), `.timeArrival` (extract time + lag suffix).
         - Flight details: `.detailInformation` (flight number e.g. `NH843`, `SQ899`, `TG629`, `UA838`, `VN593`; aircraft `<a>789</a>` or `<span>359</span>`/`32Q`/`7M8`/`77W`; operating carrier `"Operated by AirJapan"`, `"Operated by Singapore Airlines"`, `"Operated by Thai Airways International"`, `"Operated by United Airlines"`), cabin text (`"Economy Class"`, `"Premium Economy"`, `"Business Class"`, `"First Class"`).
       - Handle multi-segment itineraries (`TG629 + TG401`, `NH877 + TG403`, `NH885 + SQ103`, `NH126 + UA1210`, `HO1306 + NH976 + NH990`), updating segment dates across midnight/layovers.
  2. **CRITICAL PARTNER & WAITLIST RULE — `.flagWait` vs `.deactive`:**
     - **Waitlist is determined STRICTLY by `<p class="flagWait">Waitlisted</p>` — NEVER by `.deactive`!**
     - Verified live on `TYO -> SIN` (`2027-01-20`):
       - Under `#selectAward01` (`value="1400"`, `"1 ANA Award"`): `NH843` had `.flagWait` *without* `.deactive`; `NH877+TG403`, `NH885+SQ103`, `NH855+SQ963` had `.deactive` + `aria-disabled="true"` **without** `.flagWait` and carried `<img src="...icon_award_family_02.png">` because they are **OPEN Star Alliance partner awards**!
       - Clicking `#selectAward02` (`value="1200"`, `"2 Star Alliance Award"`) flipped those 3 partner cards to active (`icon_award_family_02_on.png`) and flipped open `NH803`/`NH841`/`NH801` to `.deactive` without `.flagWait`!
     - Therefore: **parse ALL `div.itinModeAvailabilityResult` cards** regardless of `.deactive`; mark `waitlisted: card.find('.flagWait').length > 0`, and extract award family from `img[src*="icon_award_family_"]` (`01` = ANA Award, `02` = Star Alliance Award, `03` = other partner award).
  3. **Fix `RE_LAG_DAYS` Regex Bug (`parser.ts:17`):**
     - Current `RE_LAG_DAYS = /[+-]\d+$/` fails on live `<div class="timeArrival">15:25<span>+1day</span></div>` (`15:25+1day` ends in `day`, not a digit).
     - Update to `/([+-]\d+)(?:\s*days?)?$/i` (or parse `span` inside `.timeArrival` directly) so `+1day` / `-1day` parses `lagDays: 1` / `-1`.
  4. **Footer Mileage & Taxes (`parser.ts:311-312`):**
     - Parse `"Required mileage <N> Miles"` and `"Taxes/Fees/Charges/Airline Charges JPY <N>"` + `"For <N> passenger(s)"` (divide total by passenger count if needed, or inspect whether ANA footer shows per-pax vs total for 2+ pax — verify with `For <N> passenger(s)`).
     - Support optional sidecar/multi-snapshot award pricing (e.g., if `NHSearcher` saved both `1400` ANA Award and `1200` Star Alliance Award footer prices after client-side radio switching, attach the matching `mileageCost` & `fees` to `family_01` vs `family_02` cards!).
  5. **Empty Results, Modals & Post-CAPTCHA Detection (`parser.ts:201-225`):**
     - Return `[]` cleanly when:
       - Empty results modal `E_A01P01_0006` (`"There are no results that match your specified search criteria..."`) is present, OR
       - ANA renders the Search Criteria page with `cardCount === 0` (observed on `HKG -> TYO` `CFF4` Premium Economy).
     - Detect CAPTCHA block **strictly by DOM** (`title` includes `"Image authentication"` OR `g-recaptcha` / `"Image Authentication in order to prevent fraudulent manipulation"` present **AND** `div.itinModeAvailabilityResult` / `#selectAward01` absent) and throw `ParserError('NH response returned CAPTCHA / Image authentication page')`.
     - **NEVER fail solely on `captcha.xhtml` in the URL** — after solving reCAPTCHA, ANA JSF forwards server-side so `pathname` stays `/rei21a/international_asw/pages/common/captcha.xhtml` while rendering valid `"Flight Search Results | ANA"`.
  6. **Expand `ANA_CITY_DISPLAY_MAP` (`parser.ts:30-54`):**
     - Ensure live observed display names resolve cleanly (e.g., `'bangkok (bkk)' -> 'BKK'`, `'kuala lumpur' -> 'KUL'`, `'jakarta' -> 'CGK'`, `'hanoi' -> 'HAN'`, `'los angeles (lax)' -> 'LAX'`, `'denver' -> 'DEN'`, `'tokyo (all)' -> 'TYO'`, etc., leveraging `getAllAirports()` fallback where possible).

### T2.2 — Add Sanitized 2026 NH Fixtures & Expand Tests
- **Files:** `tests/fixtures/nh/`, `tests/nh.parser.test.ts`
- **Fixtures to Add (Synthetic, Allowlisted, Zero PII/Tokens):**
  1. `nh-rei-2026-mixed-partner.html`: `TYO -> SIN` Economy with `#selectAward01` (`1400`, `15,000 Miles` / `JPY 38,730`) + `#selectAward02` (`1200`), `NH843` (`.flagWait` without `.deactive`), `NH801` (open + `<span>+1day</span>`), and `NH877+TG403` / `NH885+SQ103` (`.deactive` without `.flagWait`, `icon_award_family_02.png` — MUST parse as open Star Alliance partner awards!).
  2. `nh-rei-2026-transpacific-ua.html`: `TYO -> SFO` with `NH008` (`.deactive` + `.flagWait`), `UA838` (open, `16:55 -> 09:30` same day), and `NH126+UA1210` (2-segment mixed NH+UA).
  3. `nh-rei-2026-empty-modal.html`: `E_A01P01_0006` empty results modal (must return `[]`).
  4. `nh-rei-2026-captcha-block.html`: `"Image authentication | ANA"` with reCAPTCHA iframe and zero cards (must throw `ParserError`).
- **Gate:** `npm run check:fixtures` and `npm test` must pass.

### T2.3 — Implement `NHSearcher` + `isLoggedIn` + Arrow-Button `modify()`
- **Files:** `src/engines/nh/searcher.ts` (new), `src/engines/nh/index.ts`
- **Config Updates (`src/engines/nh/index.ts`):**
  - Bump `parserVersion` to `'nh@2.0'`.
  - Change `throttling` from `THROTTLING_PROFILES.fast` (`5–20s`, `90 req/hr`) to **`THROTTLING_PROFILES.slow`** (`30–45s`, `45 req/hr`) and enforce a conservative per-run search cap (e.g., max 4–6 searches per run / cooldown on warning).
  - Add `modifiable: ['departDate', 'returnDate']` so `Engine.tryModify()` invokes `NHSearcher.modify()`.
  - Wire `createSearcher: (engine) => new NHSearcher(engine)`.
- **Dynamic `/rei*/` Prefix Handling:**
  - ANA load-balances across `/rei<2-digits><letter>/` prefixes (`rei21d`, `rei22e`, `rei21a` observed across 3 sessions). Extract `/\/(rei[0-9a-z]+)\//i` dynamically from `page.url()` after entering international award search—never hardcode `rei21d`/`rei22e`/`rei21a`.
- **`isLoggedIn(page)` Implementation:**
  - Check for `a.btnBase.btnLogout` and/or `form[id^="sessionKeeperContainer"]` (`#sessionKeeperContainer\\:cmnSessionKeepingButton`).
- **`search(page, query, results)` Implementation (STRICT Human-Like UI Input):**
  - **CRITICAL ANTI-BOT RULE:** Never mutate hidden inputs (`#departureAirportCode:field`, `#arrivalAirportCode:field`, `#awardDepartureDate:field`) directly via `page.evaluate()`—that triggered reCAPTCHA v2 on Check 4.
  - Use genuine Playwright interactions with human-like delays:
    1. Click `One way` or `Round trip` tab (`[role="tab"]`) as appropriate (stays on `award_search_roundtrip_input.xhtml` in-place).
    2. Click `#departureAirportCode\\:field_pctext`, type IATA code with `delay: 60–120ms`, wait for suggest listbox (`#suggest_<IATA>` or `[role="option"]`), click the option (or `ArrowDown` + `Enter`). Verify hidden `#departureAirportCode\\:field` populated.
    3. Repeat for `#arrivalAirportCode\\:field_pctext`.
    4. Click `#awardDepartureDate\\:field_pctext` (and return date for roundtrip), navigate the month headings (`h4`, e.g. `"Jan 2027"`), and click the real day link (e.g. `WE 20`).
    5. Ensure `input[name="comparisonSearchType"]` (`+/- 3 days`) is unchecked for exact-date searches.
    6. `selectOption` on `select[name="boardingClass"]` (`economy -> CFF1`, `premium -> CFF4`, `business -> CFF2`, `first -> CFF3`) and `select[name="adult:count"]` (`query.quantity`).
    7. Click real `Search` button and wait for navigation/DOM settle.
  - **Post-search validation:**
    - Check DOM (NOT URL alone!) for `"Image authentication"` / `iframe[title="reCAPTCHA"]` without `div.itinModeAvailabilityResult` -> immediately throw `BotDetectedError`!
    - Check `/error/` redirect -> `BlockedAccessError`; logout -> `LoginFailedError`.
    - Dismiss `W_A01P02_0003` / `W_A01P02_0004` `Confirm` modal only if calendar mode is used.
  - **Client-Side Award Type Radio Capture (0 Extra Requests):**
    - On the loaded results page, inspect all `input[type="radio"][name="selectAward"]` (`#selectAward01` `value="1400"`, `#selectAward02` `value="1200"`, etc.).
    - Because switching radios is **100% client-side (0 XHRs)**, click each available radio locally to read its footer `Required mileage` & `Taxes/Fees` (recording a small sidecar JSON or metadata alongside `results.saveHTML('results', html)` so `NHParser` attaches exact mileage/taxes per award family!).
- **`modify(page, diff, query, lastQuery, results)` Implementation (Sequential Arrow Button Emulation):**
  - When currently on Flight Search Results (`div.itinModeAvailabilityResult` or `#selectAward01` present) AND only `departDate` (or `returnDate`) changed by **exactly `+1` or `-1` day**:
    - Click the `button:has-text("Depart Next day")` (`▶`) or `button:has-text("Depart Previous day")` (`◀`) button (JSF Ajax `mojarra.ab`).
    - Wait for `.itineraryDate em` text to update to the target date (e.g., `"Jan 21"`) and for any Ajax spinner/loading overlay to finish.
    - Re-check for CAPTCHA/error modal, capture client-side Award Type pricing + updated HTML into `results`, and return `true`.
  - Return `false` (falling back to `Search Again` / full search) if the date shift is `> 1` day, route/cabin/pax changed, or the previous date had an empty-results page with no arrow buttons.
- **Unit Tests:** Mock Playwright `Page` tests for `NHSearcher` covering dynamic `/rei*/` extraction, `isLoggedIn`, cabin code mapping (`CFF1..CFF4`), client-side radio pricing capture, `modify()` `±1` day arrow click + fallback, and DOM-based reCAPTCHA detection (including post-CAPTCHA `captcha.xhtml` valid results NOT falsely triggering `BotDetectedError`).

### T2.4 — Live NH End-to-End Verification
- Confirm `▶` (`Depart Next day`) Ajax DOM update selector once live on an authenticated session.
- Verify `npm run cli -- auth nh` + 1–2 slow-paced (`30–45s`) `flightplan search nh` runs.
- Verify offline `flightplan import` with a saved 2026 `rei*` HTML page -> `NHParser` -> SQLite -> `/api/calendar` UI.

---

## Track 3 — Post-5B/6B & Future Backlog

### T3.1 — Update `REVAMP_PLAN.md`
- Check off **Milestone 5B** and **Milestone 6B** in `REVAMP_PLAN.md` once T1.1–T1.4 and T2.1–T2.4 are verified.

### T3.2 — Net-New QF (Qantas) Engine (Unscheduled)
- Noted in `REVAMP_PLAN.md` as a net-new integration after `NH` and `CX`. Needs initial recon, allowlisted fixtures, `QFParser`, `QFSearcher`, and registry wiring in `src/engines/index.ts`.

---

## Appendix — Empirical Live Reference Cheatsheet (Dec 2026)

### Cathay Pacific (`CX`) Quick Reference
| Item | Observed Live Value (Dec 2026) |
| :--- | :--- |
| Entry page | `https://www.cathaypacific.com/cx/en_HK/book-a-trip/redeem-flights/redeem-flight-awards.html` |
| Search handoff | `GET/POST https://api.cathaypacific.com/redibe/IBEFacade` (`ACTION=RED_AWARD_SEARCH`, `TRIPTYPE=O\|R`, `CABINCLASS=Y\|W\|C\|F`, `ADULT`, `CHILD`, `FLEXIBLEDATE=true`, `ORIGIN[1]`, `DESTINATION[1]`, `DEPARTUREDATE[1]`, `ORIGIN[2]`, `DESTINATION[2]`, `DEPARTUREDATE[2]`) |
| Availability page | `https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/availability` |
| Date-strip switch | `POST https://book.cathaypacific.com/CathayPacificAwardV3/dyn/air/booking/upsell?TAB_ID=<redacted>` (`application/x-www-form-urlencoded`, `WDS_CURRENT_STEP=UPSELL`, `WDS_DATE=YYYYMMDD0000,`) |
| Miles lookup | `POST https://api.cathaypacific.com/redibe/milesInfo/v2.0` (`{ milesInfoList: [...] }` -> `{ milesInfo, co2eInfo }`) |
| `CALENDAR` availability | `window.pageBom.modelObject.availabilities.upsell.associations[key].boundAssociations[*].lsa` (`1..9`), `recommendations[recoId].rbdsPerBound`, `recommendationPrice.pricePerTravellerTypes.ADT` |
| `SCHEDULE_DRIVEN` availability | `bounds[*].flights[*].segments[*].cabins[R\|N\|B\|F].status` (`'1'..'9'`, `'C'`, `'N'`, `'X'`, `'L'`); warning `modelObject.messages` code `'5003'` (`isContainingErrors: false`) |
| Anti-bot stack | Akamai (`_abck`, `bm_sz`, `ak_bmsc`) + Imperva (`x-cdn: Imperva`, `x-iinfo`, `reese84`, `incap_ses_*`) + Queue-IT (`QueueITAccepted-*`) |
| Safe pacing | `>=12–20s` jittered, ~20-query cap per `TAB_ID`, prefer `POST /upsell` date strip |

### ANA (`NH`) Quick Reference
| Item | Observed Live Value (Dec 2026) |
| :--- | :--- |
| Dynamic host/prefix | `https://aswbe-i.ana.co.jp/{rei*}/...` (observed `rei21d`, `rei22e`, `rei21a`) |
| Search input | `/{prefix}/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml` (`#conditionInput`) |
| Results / Calendar | `.../award_search_roundtrip_result_owd.xhtml`, `.../award_search_roundtrip_calendar.xhtml` (also `.../common/captcha.xhtml` after post-CAPTCHA JSF forward!) |
| Cabin `<select>` | `select[name="boardingClass"]`: `CFF1` (Economy), `CFF4` (Premium Economy), `CFF2` (Business), `CFF3` (First) |
| Logged-in markers | `a.btnBase.btnLogout`, `#sessionKeeperContainer\\:cmnSessionKeepingButton` |
| Award Type radios | `input[name="selectAward"]`: `#selectAward01` (`value="1400"` = `1 ANA Award`), `#selectAward02` (`value="1200"` = `2 Star Alliance Award`); **switching is 100% client-side (0 XHRs)** |
| Card status rules | `div.itinModeAvailabilityResult`; **waitlisted = `.flagWait` ONLY**; `.deactive` without `.flagWait` = **open under another Award Type** (`img[src*="icon_award_family_0X"]`) |
| Arrival lag markup | `<div class="timeArrival">15:25<span>+1day</span></div>` |
| Empty / Warning modals | `E_A01P01_0006` (no results), `W_A01P02_0003`, `W_A01P02_0004`, or Search Criteria page with `cardCount === 0` |
| Anti-bot / Safe pacing | Akamai + Google reCAPTCHA v2 (`"Image authentication | ANA"`). Use `THROTTLING_PROFILES.slow` (`30–45s`), real UI typing + `#suggest_<IATA>` clicks, `▶`/`◀` Ajax arrow for `±1` day `modify()`, strict per-run cap, halt immediately on CAPTCHA. |
