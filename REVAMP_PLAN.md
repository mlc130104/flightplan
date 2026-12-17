# Flightplan 2026 Revamp Plan

This file tracks progress across sessions on the `revamp` branch. Legacy 2020 code remains intact on `master` for reference (`git show master:<path>`).

## Agreed Architecture & Stack
- **Runtime**: Node.js `>=22.5.0` (verified on `v26.10.0`), TypeScript, ESM (`"type": "module"`)
- **Database**: Built-in `node:sqlite` (`DatabaseSync`) with foreign keys and secondary indexes
- **Date/Time**: `luxon` (IANA timezones)
- **Server**: Express 5 + Zod validation
- **Frontend**: Vite + React 19 + TypeScript + Tailwind CSS (Clean Multi-Month Calendar Grid)
- **Scraping**: Playwright with persistent browser profiles + interactive `auth` command (zero paid third-party services)
- **Priority Airlines**: `NH` (ANA Mileage Club) first, then `CX` (Cathay / Asia Miles)
- **Testing**: `vitest` + `supertest`

---

## Milestones

- [x] **Milestone 0 — Repo Prep & Progress Tracker**
  - Create `revamp` branch, update `.gitignore`, add `REVAMP_PLAN.md`, remove legacy JS backend/test files on `revamp`.
- [x] **Milestone 1 — Runtime, Database & API Server**
  - Modern TypeScript/ESM `package.json`, `tsconfig.json`, `vitest.config.ts`.
  - Indexed `node:sqlite` schema & repository (`FlightplanDb`) with batched segment queries.
  - Express 5 server (`/api/health`, `/api/config`, `/api/search`, `/api/stats`) with Zod validation.
  - `scripts/seed-dev-db.ts` for NH/CX test data + `vitest` / `supertest` test suite.
- [ ] **Milestone 2 — Modern Web UI (Multi-Month Grid)**
  - Replace `client/` with Vite + React 19 + TypeScript + Tailwind CSS.
  - Search/filter bar (persisted in `localStorage`), color-coded Multi-Month Calendar Grid + Legend, and Flight/Segment detail drawer.
- [ ] **Milestone 3 — Core Engine Abstraction & CLI**
  - Port `Query`, `Segment`, `Flight`, `Award`, `BookingClass`, `Results`, `Config` to TypeScript.
  - Playwright `Engine` & `Searcher` with persistent `userDataDir` profiles, interactive `auth` lifecycle, and XHR/JSON interception helpers.
  - CLI (`auth`, `search`, `parse`, `stats`, `cleanup`, `server`) + `mock` engine end-to-end tests.
- [ ] **Milestone 4 — Reference Data Pipeline**
  - `scripts/update-data.ts` pulling open airport/timezone/airline/aircraft datasets into generated JSON + `DataStore` helper.
- [ ] **Milestone 5 — NH (ANA Mileage Club) Engine**
  - **5A**: Interactive `auth nh` reconnaissance + anonymized fixture capture (`test/fixtures/nh/`).
  - **5B**: `NHSearcher` & `NHParser` + offline `vitest` fixture tests + live verification.
- [ ] **Milestone 6 — CX (Cathay / Asia Miles) Engine**
  - **6A**: Interactive `auth cx` reconnaissance + anonymized fixture capture (`test/fixtures/cx/`).
  - **6B**: `CXSearcher` & `CXParser` + offline `vitest` fixture tests + live verification.

---

## Resuming in a New Session
Say: *"Continue `REVAMP_PLAN.md` — start Milestone X"* (where `X` is the next unchecked item above).
