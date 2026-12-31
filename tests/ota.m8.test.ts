import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Engine } from '../src/core/Engine.js'
import { Query, type QueryParams } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { SearcherError } from '../src/core/Searcher.js'
import {
  resolveLiveTargetsForEngine,
  searchAirportsAndMetros
} from '../src/data/metros.js'
import { FlightplanDb } from '../src/db/repository.js'
import { LATEST_SCHEMA_VERSION } from '../src/db/schema.js'
import { asConfig } from '../src/engines/as/index.js'
import { cxConfig } from '../src/engines/cx/index.js'
import { nhConfig } from '../src/engines/nh/index.js'
import { NHSearcher } from '../src/engines/nh/searcher.js'
import { AccountSessionManager, type ManagedEngineHandle } from '../src/server/accounts.js'
import { createApp } from '../src/server/app.js'
import { LiveSearchQueue } from '../src/server/liveQueue.js'
import type { SystemNotifier } from '../src/server/notifier.js'
import type { BurstQuotaStatus } from '../src/types.js'

const AS_FIXTURE = JSON.parse(
  fs.readFileSync(path.resolve('tests/fixtures/as/as-hkg-tyo-atmos-2026.json'), 'utf8')
)

describe('Milestone 8 — Per-Engine Metros, Multi-O/D +-Days Queue, Schema v3 & Scratchpad', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-m8-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('enforces per-engine supportedMetros compression/expansion, non-colliding PVG+SHA / TPE+TSA presets, and strict NH typeahead matching', async () => {
    // 1. CX, NH, and AS compress HND + NRT -> TYO, while preserving HND alone as HND
    expect(resolveLiveTargetsForEngine(['HND', 'NRT'], cxConfig.supportedMetros)).toEqual({
      liveTargets: ['TYO'],
      compressedMetros: ['TYO'],
      expandedMetros: []
    })
    expect(resolveLiveTargetsForEngine(['HND'], asConfig.supportedMetros)).toEqual({
      liveTargets: ['HND'],
      compressedMetros: [],
      expandedMetros: []
    })

    // 2. Airport-only engine (supportedMetros = {}) expands TYO -> ['HND', 'NRT'] automatically
    expect(resolveLiveTargetsForEngine(['TYO'], {})).toEqual({
      liveTargets: ['HND', 'NRT'],
      compressedMetros: [],
      expandedMetros: ['TYO']
    })

    // 3. Unverified metro LON expands to individual airports even on CX until live-whitelisted
    const lonOnCx = resolveLiveTargetsForEngine(['LON'], cxConfig.supportedMetros)
    expect(lonOnCx.expandedMetros).toEqual(['LON'])
    expect(lonOnCx.liveTargets).toContain('LHR')
    expect(lonOnCx.liveTargets).toContain('LGW')

    // 4. Ambiguous airport-colliding cities Shanghai (PVG+SHA) & Taipei (TPE+TSA) NEVER collapse into SHA or TPE
    expect(resolveLiveTargetsForEngine(['PVG', 'SHA'], cxConfig.supportedMetros).liveTargets).toEqual([
      'PVG',
      'SHA'
    ])
    expect(resolveLiveTargetsForEngine(['TPE', 'TSA'], nhConfig.supportedMetros).liveTargets).toEqual([
      'TPE',
      'TSA'
    ])

    // 5. Fuzzy city search returns Multi-Chip presets for Shanghai and Taipei
    const shanghaiItems = searchAirportsAndMetros('Shanghai', 5)
    expect(shanghaiItems[0].isCityPreset).toBe(true)
    expect(shanghaiItems[0].presetAirports).toEqual(['PVG', 'SHA'])

    const taipeiItems = searchAirportsAndMetros('Taipei', 5)
    expect(taipeiItems[0].isCityPreset).toBe(true)
    expect(taipeiItems[0].presetAirports).toEqual(['TPE', 'TSA'])

    // 6. NHSearcher refuses blind ArrowDown+Enter fallback when an unverified code is absent from #suggest_
    const stubEngine = {
      id: 'NH',
      config: nhConfig,
      page: null,
      _triggerCooldown: vi.fn()
    } as unknown as Engine
    const nhSearcher = new NHSearcher(stubEngine)
    const missingSuggestPage = {
      url: () =>
        'https://aswbe-i.ana.co.jp/rei21a/international_asw/pages/award/search/roundtrip/award_search_roundtrip_input.xhtml',
      title: async () => 'ANA Mileage Club',
      content: async () => '<html><body></body></html>',
      on: () => {},
      off: () => {},
      locator: (sel: string) => {
        const node = {
          count: async () => 0,
          first: () => node,
          nth: () => node,
          isChecked: async () => false,
          innerText: async () => '',
          waitFor: async () => {
            if (sel.includes('#suggest_')) throw new Error('missing option')
          },
          click: async () => {},
          fill: async () => {},
          type: async () => {},
          press: async () => {
            throw new Error('Must not press ArrowDown/Enter blindly')
          }
        }
        return node
      }
    } as unknown as Page

    const badQuery = new Query({
      fromCity: 'ROM',
      toCity: 'HND',
      departDate: '2027-05-04',
      cabin: 'economy',
      quantity: 1
    })
    await expect(
      nhSearcher.search(missingSuggestPage, badQuery, new Results('NH', badQuery, null))
    ).rejects.toBeInstanceOf(SearcherError)
  })

  it('migrates SQLite v2 -> v3 additively and queries Multi-O/D + date windows accurately', async () => {
    const dir = makeTempDir()
    const dbFile = path.join(dir, 'v2.sqlite3')

    // Create a genuine user_version = 2 DB with existing request & award data
    const rawV2 = new DatabaseSync(dbFile)
    rawV2.exec(`
      CREATE TABLE requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engine TEXT NOT NULL,
        accountScope TEXT NOT NULL DEFAULT 'default',
        partners INTEGER NOT NULL,
        fromCity TEXT NOT NULL,
        toCity TEXT NOT NULL,
        departDate TEXT NOT NULL,
        returnDate TEXT,
        cabin TEXT,
        quantity INTEGER NOT NULL DEFAULT 1,
        assets TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'search',
        status TEXT NOT NULL DEFAULT 'success',
        errorMessage TEXT,
        capturedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        parsedAt TEXT,
        parserVersion TEXT,
        contentHash TEXT,
        offerCount INTEGER NOT NULL DEFAULT 1,
        isLatestSuccess INTEGER NOT NULL DEFAULT 1,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE awards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requestId INTEGER,
        engine TEXT NOT NULL,
        partner INTEGER NOT NULL,
        fromCity TEXT NOT NULL,
        toCity TEXT NOT NULL,
        date TEXT NOT NULL,
        cabin TEXT NOT NULL,
        longestCabin TEXT,
        mixed INTEGER NOT NULL,
        duration INTEGER,
        stops INTEGER NOT NULL DEFAULT 0,
        quantity INTEGER NOT NULL DEFAULT 1,
        mileage INTEGER,
        fees TEXT,
        fares TEXT NOT NULL,
        itineraryKey TEXT,
        legDirection TEXT NOT NULL DEFAULT 'outbound',
        capturedAt TEXT,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awardId INTEGER NOT NULL,
        position INTEGER NOT NULL,
        airline TEXT NOT NULL,
        flight TEXT NOT NULL,
        aircraft TEXT,
        fromCity TEXT NOT NULL,
        toCity TEXT NOT NULL,
        date TEXT NOT NULL,
        departure TEXT NOT NULL,
        arrival TEXT NOT NULL,
        duration INTEGER,
        nextConnection INTEGER,
        cabin TEXT,
        stops INTEGER NOT NULL DEFAULT 0,
        lagDays INTEGER NOT NULL DEFAULT 0,
        bookingCode TEXT,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE offers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awardId INTEGER NOT NULL,
        requestId INTEGER,
        engine TEXT NOT NULL,
        legDirection TEXT NOT NULL DEFAULT 'outbound',
        fareCode TEXT NOT NULL,
        fareName TEXT NOT NULL,
        saver INTEGER NOT NULL DEFAULT 1,
        cabin TEXT NOT NULL,
        segmentCabins TEXT NOT NULL,
        longestCabin TEXT,
        mixed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        requestedPassengers INTEGER NOT NULL DEFAULT 1,
        seatsKnown INTEGER,
        seatsExact INTEGER NOT NULL DEFAULT 0,
        mileage INTEGER,
        cashAmount REAL,
        cashCurrency TEXT,
        fees TEXT,
        pricingBasis TEXT,
        isConfirmedPair INTEGER NOT NULL DEFAULT 0,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO requests (engine, partners, fromCity, toCity, departDate, assets, status, isLatestSuccess)
      VALUES ('AS', 1, 'HKG', 'HND', '2027-05-03', '{}', 'success', 1);
      INSERT INTO awards (requestId, engine, partner, fromCity, toCity, date, cabin, longestCabin, mixed, stops, quantity, mileage, fees, fares)
      VALUES (1, 'AS', 1, 'HKG', 'HND', '2027-05-03', 'business', 'business', 0, 0, 2, 15000, '46.20 USD', 'CS+');
      INSERT INTO segments (awardId, position, airline, flight, fromCity, toCity, date, departure, arrival, cabin)
      VALUES (1, 0, 'JL', 'JL26', 'HKG', 'HND', '2027-05-03', '15:15', '20:25', 'business');
      INSERT INTO offers (awardId, requestId, engine, fareCode, fareName, cabin, segmentCabins, longestCabin, status, seatsKnown, seatsExact, mileage, cashAmount, cashCurrency, fees)
      VALUES (1, 1, 'AS', 'CS', 'Partner Business Saver', 'business', '["business"]', 'business', 'open', 2, 1, 15000, 46.2, 'USD', '46.20 USD');
      PRAGMA user_version = 2;
    `)
    rawV2.close()

    const db = new FlightplanDb(dbFile)
    try {
      expect(db.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION)
      expect(LATEST_SCHEMA_VERSION).toBe(3)

      // Add a second route TPE -> KIX on 2027-05-05
      const req2 = db.insertRequest({
        engine: 'AS',
        partners: true,
        fromCity: 'TPE',
        toCity: 'KIX',
        departDate: '2027-05-05',
        assets: '{}',
        status: 'success'
      })
      db.insertAwardWithSegments(
        {
          requestId: req2,
          engine: 'AS',
          partner: true,
          fromCity: 'TPE',
          toCity: 'KIX',
          date: '2027-05-05',
          cabin: 'business',
          longestCabin: 'business',
          mixed: false,
          stops: 0,
          quantity: 2,
          mileage: 15000,
          fees: '39.80 USD',
          fares: 'CS+'
        },
        [
          {
            position: 0,
            airline: 'JX',
            flight: 'JX820',
            fromCity: 'TPE',
            toCity: 'KIX',
            date: '2027-05-05',
            departure: '08:30',
            arrival: '12:15',
            cabin: 'business'
          }
        ],
        [
          {
            requestId: req2,
            engine: 'AS',
            legDirection: 'outbound',
            fareCode: 'CS',
            fareName: 'Partner Business Saver',
            saver: true,
            cabin: 'business',
            segmentCabins: ['business'],
            longestCabin: 'business',
            mixed: false,
            status: 'open',
            requestedPassengers: 1,
            seatsKnown: 2,
            seatsExact: true,
            mileage: 15000,
            cashAmount: 39.8,
            cashCurrency: 'USD',
            fees: '39.80 USD'
          }
        ]
      )

      const app = createApp(db)
      const searchRes = await request(app).get('/api/search').query({
        fromCities: 'HKG,TPE',
        toCities: 'HND,KIX',
        startDate: '2027-05-02',
        endDate: '2027-05-06',
        direction: 'oneway',
        quantity: '1'
      })
      expect(searchRes.status).toBe(200)
      expect(searchRes.body.total).toBe(2)
      expect(searchRes.body.items.map((i: { fromCity: string; toCity: string }) => `${i.fromCity}->${i.toCity}`)).toEqual([
        'HKG->HND',
        'TPE->KIX'
      ])
    } finally {
      db.close()
    }
  })

  it('skips <60m cached cells, pauses NH excess burst cells for manual Continue Remaining, and syncs Scratchpad live status (changed -> gone)', async () => {
    const db = new FlightplanDb(':memory:')
    const profileRoot = makeTempDir()
    for (const eng of ['CX', 'NH']) {
      const d = path.join(profileRoot, eng.toLowerCase())
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(path.join(d, 'Cookies'), 'ok')
    }

    let nhQuotaRemaining = 5
    const executedByEngine: Record<string, string[]> = { AS: [], CX: [], NH: [] }

    const makeHandle = (id: string): ManagedEngineHandle => ({
      id,
      page: null,
      initialize: async () => {},
      isLoggedIn: async () => true,
      gotoHomeOrSearch: async () => {},
      getQuotaStatus: (): BurstQuotaStatus => ({
        limit: id === 'NH' ? 5 : 18,
        used: id === 'NH' ? 5 - nhQuotaRemaining : 0,
        remaining: id === 'NH' ? nhQuotaRemaining : 18,
        windowMs: 20 * 60_000,
        resetAt: null
      }),
      close: async () => {},
      search: async (input: Query | QueryParams) => {
        const q = input instanceof Query ? input : new Query(input)
        executedByEngine[id].push(`${q.fromCity}->${q.toCity}@${q.departDate}`)
        if (id === 'NH') {
          nhQuotaRemaining = Math.max(0, nhQuotaRemaining - 1)
        }
        const res = new Results(id, q, null)
        await delay(10)
        if (id === 'AS') {
          await res.saveJSON('results', AS_FIXTURE)
        } else {
          await res.saveJSON('results', { noFlights: true, pageBom: [] })
        }
        return res
      }
    })

    const stubNotifier = { notify: async () => {} } as unknown as SystemNotifier
    const accounts = new AccountSessionManager({
      profileDirResolver: (id) => path.join(profileRoot, id.toLowerCase()),
      notifier: stubNotifier,
      engineFactory: makeHandle
    })
    const liveQueue = new LiveSearchQueue(db, accounts, { dataDir: null })
    const app = createApp(db, { accounts, liveQueue })

    try {
      // 1. Seed a fresh (<60m) AS check on HKG -> TYO for 2027-05-04
      db.insertRequest({
        engine: 'AS',
        partners: true,
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-04',
        assets: '{}',
        status: 'success',
        capturedAt: new Date(Date.now() - 5 * 60_000).toISOString()
      })

      // 2. Preview HKG -> [HND, NRT] on 2027-05-04 +- 3d (7 days) for AS & NH
      const previewRes = await request(app).post('/api/live/jobs/preview').send({
        mode: 'step_dates',
        fromCities: ['HKG'],
        toCities: ['HND', 'NRT'],
        departDate: '2027-05-04',
        flexDays: 3,
        forceRefresh: false,
        cabin: 'business',
        quantity: 1,
        engines: ['AS', 'NH']
      })
      expect(previewRes.status).toBe(200)
      const asPlan = previewRes.body.plan.engines.find((e: { engine: string }) => e.engine === 'AS')
      const nhPlan = previewRes.body.plan.engines.find((e: { engine: string }) => e.engine === 'NH')

      // Both compress ['HND', 'NRT'] -> ['TYO']
      expect(asPlan.compressedMetros).toEqual(['TYO'])
      expect(asPlan.skippedFreshCached).toBe(1) // 2027-05-04 skipped!
      expect(asPlan.willRunNow).toBe(6)
      expect(asPlan.willPauseForCooldown).toBe(0)

      // NH has 5/5 quota -> runs closest 5 days around May 4 (May 2..6), pauses 2 days (May 1 & May 7)
      expect(nhPlan.willRunNow).toBe(5)
      expect(nhPlan.willPauseForCooldown).toBe(2)

      // 3. Enqueue & wait until job reaches `paused_cooldown`
      const enqueueRes = await request(app).post('/api/live/jobs').send({
        mode: 'step_dates',
        fromCities: ['HKG'],
        toCities: ['HND', 'NRT'],
        departDate: '2027-05-04',
        flexDays: 3,
        forceRefresh: false,
        cabin: 'business',
        quantity: 1,
        engines: ['AS', 'NH']
      })
      expect(enqueueRes.status).toBe(202)
      const jobId = enqueueRes.body.job.id as string

      for (let i = 0; i < 40; i++) {
        const check = await request(app).get('/api/live/jobs')
        const j = check.body.jobs.find((x: { id: string }) => x.id === jobId)
        if (j.status === 'paused_cooldown') break
        await delay(20)
      }

      // AS ran 6 sequential dates skipping May 4; NH ran the 5 closest dates in chronological order (May 2, 3, 4, 5, 6)!
      expect(executedByEngine.AS).toEqual([
        'HKG->TYO@2027-05-01',
        'HKG->TYO@2027-05-02',
        'HKG->TYO@2027-05-03',
        'HKG->TYO@2027-05-05',
        'HKG->TYO@2027-05-06',
        'HKG->TYO@2027-05-07'
      ])
      expect(executedByEngine.NH).toEqual([
        'HKG->TYO@2027-05-02',
        'HKG->TYO@2027-05-03',
        'HKG->TYO@2027-05-04',
        'HKG->TYO@2027-05-05',
        'HKG->TYO@2027-05-06'
      ])

      // Simulate NH 20-minute window freeing up & user clicking "Continue Remaining"
      nhQuotaRemaining = 5
      const contRes = await request(app).post(`/api/live/jobs/${jobId}/continue`)
      expect(contRes.status).toBe(200)

      for (let i = 0; i < 30; i++) {
        const check = await request(app).get('/api/live/jobs')
        const j = check.body.jobs.find((x: { id: string }) => x.id === jobId)
        if (j.status === 'completed') break
        await delay(20)
      }
      expect(executedByEngine.NH.slice(5)).toEqual([
        'HKG->TYO@2027-05-01',
        'HKG->TYO@2027-05-07'
      ])

      // 4. Test Scratchpad CRUD & Live Sync (snapshot -> changed -> gone without auto-deleting!)
      const t0 = '2027-01-01T00:00:00.000Z'
      const pinRes = await request(app).post('/api/scratchpad').send({
        pinKey: '2027-05-10:HKG-HND:JL26|AS|business',
        role: 'primary',
        engine: 'AS',
        cabin: 'business',
        flightDate: '2027-05-10',
        fromCity: 'HKG',
        toCity: 'HND',
        departure: '15:15',
        arrival: '20:25',
        duration: 250,
        stops: 0,
        totalLagDays: 0,
        flightDesignators: 'JL26',
        carrierLabel: 'Japan Airlines',
        aircraftLabel: 'Boeing 787-8',
        physicalFlightKey: '2027-05-10:HKG-HND:JL26',
        snapshotMileage: 15000,
        snapshotFees: '46.20 USD',
        snapshotSeatsKnown: 2,
        snapshotSeatsExact: true,
        snapshotStatus: 'open',
        pinnedCapturedAt: t0
      })
      expect(pinRes.status).toBe(201)
      const pinId = pinRes.body.item.id as number

      // Newer check at t1 drops seats from 2 -> 1
      const t1 = '2027-01-01T01:00:00.000Z'
      const reqChanged = db.insertRequest({
        engine: 'AS',
        partners: true,
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-10',
        assets: '{}',
        status: 'success',
        capturedAt: t1
      })
      db.insertAwardWithSegments(
        {
          requestId: reqChanged,
          engine: 'AS',
          partner: true,
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-05-10',
          cabin: 'business',
          longestCabin: 'business',
          mixed: false,
          stops: 0,
          quantity: 1,
          mileage: 15000,
          fees: '46.20 USD',
          fares: 'CS+',
          capturedAt: t1
        },
        [
          {
            position: 0,
            airline: 'JL',
            flight: 'JL26',
            fromCity: 'HKG',
            toCity: 'HND',
            date: '2027-05-10',
            departure: '15:15',
            arrival: '20:25',
            cabin: 'business'
          }
        ],
        [
          {
            requestId: reqChanged,
            engine: 'AS',
            legDirection: 'outbound',
            fareCode: 'CS',
            fareName: 'Partner Business Saver',
            saver: true,
            cabin: 'business',
            segmentCabins: ['business'],
            longestCabin: 'business',
            mixed: false,
            status: 'open',
            requestedPassengers: 1,
            seatsKnown: 1,
            seatsExact: true,
            mileage: 15000,
            cashAmount: 46.2,
            cashCurrency: 'USD',
            fees: '46.20 USD'
          }
        ]
      )

      const padChanged = await request(app).get('/api/scratchpad')
      expect(padChanged.body.items[0].syncState).toBe('changed')
      expect(padChanged.body.items[0].snapshotSeatsKnown).toBe(2)
      expect(padChanged.body.items[0].latestSeatsKnown).toBe(1)

      // Toggle role to backup via PATCH
      const patchRes = await request(app).patch(`/api/scratchpad/${pinId}`).send({ role: 'backup' })
      expect(patchRes.status).toBe(200)
      expect(patchRes.body.item.role).toBe('backup')

      // Newer check at t2 returns 0 flights -> item stays in Scratchpad flagged as 'gone'!
      const t2 = '2027-01-01T02:00:00.000Z'
      db.insertRequest({
        engine: 'AS',
        partners: true,
        fromCity: 'HKG',
        toCity: 'TYO',
        departDate: '2027-05-10',
        assets: '{}',
        status: 'success',
        capturedAt: t2
      })

      const padGone = await request(app).get('/api/scratchpad')
      expect(padGone.body.items).toHaveLength(1)
      expect(padGone.body.items[0].syncState).toBe('gone')
    } finally {
      await accounts.closeAll()
      db.close()
    }
  })

  it('supports explicit Target Scan Range (startDate -> endDate up to 31d) on /api/ribbon and chronological burst execution on /api/live/jobs', async () => {
    const db = new FlightplanDb(':memory:')
    const profileRoot = makeTempDir()
    const nhDir = path.join(profileRoot, 'nh')
    fs.mkdirSync(nhDir, { recursive: true })
    fs.writeFileSync(path.join(nhDir, 'Cookies'), 'ok')

    const executedDates: string[] = []
    let nhQuotaRemaining = 5

    const makeHandle = (id: string): ManagedEngineHandle => ({
      id,
      page: null,
      initialize: async () => {},
      isLoggedIn: async () => true,
      gotoHomeOrSearch: async () => {},
      getQuotaStatus: (): BurstQuotaStatus => ({
        limit: 5,
        used: 5 - nhQuotaRemaining,
        remaining: nhQuotaRemaining,
        windowMs: 20 * 60_000,
        resetAt: null
      }),
      close: async () => {},
      search: async (input: Query | QueryParams) => {
        const q = input instanceof Query ? input : new Query(input)
        executedDates.push(q.departDate)
        nhQuotaRemaining = Math.max(0, nhQuotaRemaining - 1)
        const res = new Results(id, q, null)
        await delay(5)
        await res.saveJSON('results', { noFlights: true, pageBom: [] })
        return res
      }
    })

    const stubNotifier = { notify: async () => {} } as unknown as SystemNotifier
    const accounts = new AccountSessionManager({
      profileDirResolver: (id) => path.join(profileRoot, id.toLowerCase()),
      notifier: stubNotifier,
      engineFactory: makeHandle
    })
    const liveQueue = new LiveSearchQueue(db, accounts, { dataDir: null })
    const app = createApp(db, { accounts, liveQueue })

    try {
      // 1. /api/ribbon accepts explicit asymmetric startDate -> endDate (10 days)
      const ribbonRes = await request(app).get('/api/ribbon').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-06-01',
        endDate: '2027-06-10',
        quantity: 1
      })
      expect(ribbonRes.status).toBe(200)
      expect(ribbonRes.body.startDate).toBe('2027-06-01')
      expect(ribbonRes.body.endDate).toBe('2027-06-10')
      expect(ribbonRes.body.days).toHaveLength(10)
      expect(ribbonRes.body.days[0].date).toBe('2027-06-01')
      expect(ribbonRes.body.days[9].date).toBe('2027-06-10')

      // Rejects invalid >31d range and inverted range
      const tooWideRibbon = await request(app).get('/api/ribbon').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-06-01',
        endDate: '2027-07-05',
        quantity: 1
      })
      expect(tooWideRibbon.status).toBe(400)

      const invertedRibbon = await request(app).get('/api/ribbon').query({
        fromCity: 'HKG',
        toCity: 'TYO',
        startDate: '2027-06-10',
        endDate: '2027-06-01',
        quantity: 1
      })
      expect(invertedRibbon.status).toBe(400)

      // 2. Preview & enqueue explicit Target Scan Range (2027-06-01 -> 2027-06-07, 7 days)
      // NH runs chronologically from Start -> End (Jun 1..Jun 5), pausing Jun 6..Jun 7!
      const previewRes = await request(app).post('/api/live/jobs/preview').send({
        mode: 'step_dates',
        fromCities: ['HKG'],
        toCities: ['TYO'],
        startDate: '2027-06-01',
        endDate: '2027-06-07',
        forceRefresh: false,
        cabin: 'economy',
        quantity: 1,
        engines: ['NH']
      })
      expect(previewRes.status).toBe(200)
      expect(previewRes.body.plan.startDate).toBe('2027-06-01')
      expect(previewRes.body.plan.endDate).toBe('2027-06-07')
      expect(previewRes.body.plan.dates).toHaveLength(7)
      expect(previewRes.body.plan.engines[0].willRunNow).toBe(5)
      expect(previewRes.body.plan.engines[0].willPauseForCooldown).toBe(2)

      // Reject >31d range on /api/live/jobs/preview
      const tooWideJob = await request(app).post('/api/live/jobs/preview').send({
        mode: 'step_dates',
        fromCities: ['HKG'],
        toCities: ['TYO'],
        startDate: '2027-06-01',
        endDate: '2027-07-10',
        cabin: 'economy',
        quantity: 1,
        engines: ['NH']
      })
      expect(tooWideJob.status).toBe(400)

      const enqueueRes = await request(app).post('/api/live/jobs').send({
        mode: 'step_dates',
        fromCities: ['HKG'],
        toCities: ['TYO'],
        startDate: '2027-06-01',
        endDate: '2027-06-07',
        forceRefresh: false,
        cabin: 'economy',
        quantity: 1,
        engines: ['NH']
      })
      expect(enqueueRes.status).toBe(202)
      const jobId = enqueueRes.body.job.id as string

      for (let i = 0; i < 40; i++) {
        const check = await request(app).get('/api/live/jobs')
        const j = check.body.jobs.find((x: { id: string }) => x.id === jobId)
        if (j.status === 'paused_cooldown') break
        await delay(15)
      }

      // Strictly chronological from Scan Start -> Scan End!
      expect(executedDates).toEqual([
        '2027-06-01',
        '2027-06-02',
        '2027-06-03',
        '2027-06-04',
        '2027-06-05'
      ])

      nhQuotaRemaining = 5
      await request(app).post(`/api/live/jobs/${jobId}/continue`)
      for (let i = 0; i < 30; i++) {
        const check = await request(app).get('/api/live/jobs')
        const j = check.body.jobs.find((x: { id: string }) => x.id === jobId)
        if (j.status === 'completed') break
        await delay(15)
      }
      expect(executedDates).toEqual([
        '2027-06-01',
        '2027-06-02',
        '2027-06-03',
        '2027-06-04',
        '2027-06-05',
        '2027-06-06',
        '2027-06-07'
      ])
    } finally {
      await accounts.closeAll()
      db.close()
    }
  })
})
