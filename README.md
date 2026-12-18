# Flightplan (2026 Revamp)

Airline award availability scraper, offline parser, SQLite store, API server, and Multi-Month Calendar Explorer built on Node.js, TypeScript, Express 5, `node:sqlite`, Playwright, Vite, and React 19.

> Legacy 2020 code (`v0.3.51`) remains preserved on the `master` branch (`git show master:<path>`).

## Requirements

- **Node.js**: `>=24.0.0` (tested in CI on Node 24 and Node 26)
- **npm**: bundled with Node.js

## Quickstart

```bash
# Install root and client dependencies
npm ci
npm --prefix client ci

# Seed a local development SQLite database (db/database.sqlite3)
npm run seed

# Run API server (127.0.0.1:5000) and Vite client dev server concurrently
npm run dev
```

Open the Vite dev URL printed in the terminal (typically `http://localhost:5173`).

## CLI Reference

Run via `npm run cli -- <command>` (or `npx tsx bin/flightplan.ts <command>`):

- **`auth <engine>`**: Launch a persistent headed Playwright browser to authenticate an airline account (cookies/storage saved under `.profiles/<engine>/<account>/`).
- **`search`**: Search over a date range with explicit trip rules:
  - One-way: `--oneway`
  - Roundtrip (fixed return): `--return-date YYYY-MM-DD`
  - Roundtrip (rolling offset): `--trip-days <n>`
  - Options: `-w <engine>`, `-f <iata>`, `-t <iata>`, `-s <startDate>`, `-e <endDate>`, `-c <cabin>`, `-q <seats>`, `-p` (partners), `--ttl-hours <n>` (default `24`), `--force`, `--include-reverse-boundary`.
- **`import`**: Import an authorized single saved response (`--file <path>`) or single matching HAR entry (`--har <path> --url-match <pattern>`). Only the matched response body is extracted and stored; cookies/headers and unrelated entries are discarded.
- **`parse`**: Re-parse stored raw assets in `data/` into the SQLite `awards`, `segments`, and `offers` tables (`--force`, `--prune-failed`, `-v`).
- **`stats`**: Print database request, itinerary, offer, and route coverage statistics.
- **`cleanup`**: Remove orphaned, expired (`--older-than P30D` / `P2M` / `PT24H`), or failed (`--prune-failed`) requests and unshared asset files (`--dry-run` to preview).
- **`server`**: Start the Express 5 API server (binds to `127.0.0.1:5000` by default; optional `--host`, `--port`, `--db`, `--static-dir <built-client-dist>`).

## Verification & Scripts

```bash
npm run typecheck
npm run typecheck:client
npm test
npm run test:client
npm run check:fixtures
npm run build
npm run build:client
```

## Security, Privacy & Session Cleanup

- The API server binds to loopback (`127.0.0.1`) by default. Never point `--static-dir` at the workspace root or any directory containing `.profiles/`, `data/`, or `db/`.
- Browser profiles (`.profiles/`), raw captures (`data/`), local SQLite databases (`db/`), and `config/accounts.*` are gitignored and never committed.
- Committed test fixtures under `tests/fixtures/` are scanned by `npm run check:fixtures` for PII, cookies, auth headers, and unrecognized binaries.

To remove all saved browser sessions, raw captures, and local databases on your machine:

```bash
# macOS / Linux
rm -rf .profiles data db

# Windows PowerShell
Remove-Item -Recurse -Force .profiles, data, db
```
