import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { ingestParsedAwards, parseRequestsFromDb } from '../src/db/ingest.js'
import { FlightplanDb } from '../src/db/repository.js'
import {
  LATEST_SCHEMA_VERSION,
  UnsupportedSchemaVersionError
} from '../src/db/schema.js'
import { Award } from '../src/core/Award.js'
import { Flight } from '../src/core/Flight.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { Segment } from '../src/core/Segment.js'
import { nhConfig } from '../src/engines/nh/index.js'

describe('FlightplanDb (Schema v2, Migrations, Offers & Freshness)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-db-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('creates v2 tables, indexes, and sets PRAGMA user_version = 2 on fresh DB', () => {
    const db = new FlightplanDb(':memory:')
    dbs.push(db)
    expect(db.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION)

    const rows = db.raw
      .prepare(`SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')`)
      .all() as Array<{ type: string; name: string }>

    const names = new Set(rows.map((r) => `${r.type}:${r.name}`))
    expect(names.has('table:requests')).toBe(true)
    expect(names.has('table:awards')).toBe(true)
    expect(names.has('table:segments')).toBe(true)
    expect(names.has('table:offers')).toBe(true)
    expect(names.has('index:idx_offers_award')).toBe(true)
    expect(names.has('index:idx_offers_filter')).toBe(true)
    expect(names.has('index:idx_requests_scope')).toBe(true)
  })

  it('upgrades unversioned v0 populated DB with backup, supports rollback, and rejects newer versions', () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, 'legacy.sqlite3')

    // Create a legacy unversioned v0 DB (user_version = 0)
    const raw = new DatabaseSync(dbPath)
    raw.exec(`
      CREATE TABLE requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engine TEXT NOT NULL,
        partners INTEGER NOT NULL,
        fromCity TEXT NOT NULL,
        toCity TEXT NOT NULL,
        departDate TEXT NOT NULL,
        returnDate TEXT,
        cabin TEXT,
        quantity INTEGER NOT NULL DEFAULT 1,
        assets TEXT NOT NULL,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE awards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requestId INTEGER REFERENCES requests(id) ON DELETE CASCADE,
        engine TEXT NOT NULL,
        partner INTEGER NOT NULL,
        fromCity TEXT NOT NULL,
        toCity TEXT NOT NULL,
        date TEXT NOT NULL,
        cabin TEXT NOT NULL,
        mixed INTEGER NOT NULL,
        duration INTEGER,
        stops INTEGER NOT NULL DEFAULT 0,
        quantity INTEGER NOT NULL DEFAULT 1,
        mileage INTEGER,
        fees TEXT,
        fares TEXT NOT NULL,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awardId INTEGER NOT NULL REFERENCES awards(id) ON DELETE CASCADE,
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
      INSERT INTO requests (engine, partners, fromCity, toCity, departDate, returnDate, cabin, quantity, assets)
        VALUES ('NH', 0, 'HKG', 'HND', '2027-01-14', NULL, 'business', 1, '{}');
      INSERT INTO awards (requestId, engine, partner, fromCity, toCity, date, cabin, mixed, duration, stops, quantity, mileage, fees, fares)
        VALUES (1, 'NH', 0, 'HKG', 'HND', '2027-01-14', 'business', 0, 245, 0, 2, 35000, '124.50 USD', 'CS+');
      INSERT INTO segments (awardId, position, airline, flight, fromCity, toCity, date, departure, arrival, duration, cabin)
        VALUES (1, 0, 'NH', 'NH860', 'HKG', 'HND', '2027-01-14', '14:25', '19:30', 245, 'business');
    `)
    raw.close()

    // 1. Simulated migration failure rolls back cleanly without changing user_version
    expect(() => new FlightplanDb(dbPath, { failMigrationForTest: true })).toThrow(
      /Simulated migration failure/
    )
    const afterFail = new DatabaseSync(dbPath)
    expect((afterFail.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(0)
    afterFail.close()

    // 2. Successful upgrade creates backup and migrates awards into offers
    const upgraded = new FlightplanDb(dbPath)
    dbs.push(upgraded)
    expect(upgraded.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION)
    expect(upgraded.schemaBackupPath).toBeTruthy()
    expect(fs.existsSync(upgraded.schemaBackupPath!)).toBe(true)

    const results = upgraded.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(results).toHaveLength(1)
    expect(results[0].offers).toHaveLength(1)
    expect(results[0].offers[0].fareCode).toBe('CS')
    expect(results[0].offers[0].cashAmount).toBe(124.5)
    expect(results[0].offers[0].cashCurrency).toBe('USD')

    // 3. Reject unsupported newer schema version
    const futurePath = path.join(dir, 'future.sqlite3')
    const futureRaw = new DatabaseSync(futurePath)
    futureRaw.exec('PRAGMA user_version = 99;')
    futureRaw.close()
    expect(() => new FlightplanDb(futurePath)).toThrow(UnsupportedSchemaVersionError)
  })

  it('Review 03: preserves offer-level status/capacity and never mixes lowest price with another fare capacity', () => {
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const reqId = db.insertRequest({
      engine: 'CX',
      accountScope: 'default',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      returnDate: null,
      cabin: 'business',
      quantity: 2,
      assets: '{}'
    })

    // Same flight: 1 open saver seat (32,000 mi) + 2 waitlisted choice seats (60,000 mi)
    db.insertAwardWithSegments(
      {
        requestId: reqId,
        engine: 'CX',
        partner: false,
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        cabin: 'business',
        mixed: false,
        duration: 250,
        stops: 0,
        quantity: 2,
        mileage: 32000,
        fees: '98.20 USD',
        fares: 'CS+ C1@'
      },
      [
        {
          position: 0,
          airline: 'CX',
          flight: 'CX548',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-14',
          departure: '08:40',
          arrival: '13:50',
          duration: 250,
          cabin: 'business'
        }
      ],
      [
        {
          requestId: reqId,
          engine: 'CX',
          legDirection: 'outbound',
          fareCode: 'CS',
          fareName: 'Business Standard',
          saver: true,
          cabin: 'business',
          segmentCabins: ['business'],
          mixed: false,
          status: 'open',
          requestedPassengers: 1,
          seatsKnown: 1,
          seatsExact: true,
          mileage: 32000,
          fees: '98.20 USD'
        },
        {
          requestId: reqId,
          engine: 'CX',
          legDirection: 'outbound',
          fareCode: 'C1',
          fareName: 'Business Choice',
          saver: false,
          cabin: 'business',
          segmentCabins: ['business'],
          mixed: false,
          status: 'waitlisted',
          requestedPassengers: 2,
          seatsKnown: 2,
          seatsExact: false,
          mileage: 60000,
          fees: '98.20 USD'
        }
      ]
    )

    // Search for 2 passengers with waitlists hidden -> MUST return 0 offers
    const openForTwo = db.searchAwardsPage({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 2,
      showWaitlisted: false
    })
    expect(openForTwo.items).toHaveLength(0)

    // Search for 2 passengers with waitlists shown -> MUST return ONLY C1 at 60,000 mi (never 32,000 mi)
    const waitlistedForTwo = db.searchAwardsPage({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 2,
      showWaitlisted: true
    })
    expect(waitlistedForTwo.items).toHaveLength(1)
    expect(waitlistedForTwo.items[0].offers).toHaveLength(1)
    expect(waitlistedForTwo.items[0].offers[0].fareCode).toBe('C1')
    expect(waitlistedForTwo.items[0].mileage).toBe(60000)
  })

  it('Review 05: protects last good observation on failed refresh, corrupt re-parse, and mid-insert rollback', async () => {
    const dir = makeTempDir()
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const goodTime = '2027-01-01T10:00:00.000Z'
    const failedTime = '2027-01-02T10:00:00.000Z'
    const newerEmptyTime = '2027-01-03T10:00:00.000Z'

    const jsonPath = path.join(dir, 'good.json')
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      cabin: 'business',
      quantity: 1,
      json: { path: jsonPath, gzip: true }
    })

    const res = new Results('NH', query, null)
    await res.saveJSON('results', { ok: true })
    const goodReqId = db.insertRequest({
      engine: 'NH',
      accountScope: 'default',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      returnDate: null,
      cabin: 'business',
      quantity: 1,
      assets: JSON.stringify(res.trimContents().assets),
      status: 'pending',
      capturedAt: goodTime
    })

    const flight = new Flight([
      new Segment({
        airline: 'NH',
        flight: 'NH860',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        departure: '14:25',
        arrival: '19:30',
        cabin: 'business'
      })
    ])
    const award = new Award(
      { engine: 'NH', fare: 'CS', quantity: 1, mileageCost: 35000 },
      flight,
      nhConfig
    )
    ingestParsedAwards(db, goodReqId, [award], { capturedAt: goodTime })

    // 1. Mid-insert failure rolls back atomically, preserving prior awards on goodReqId
    const flight2 = new Flight([
      new Segment({
        airline: 'NH',
        flight: 'NH862',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        departure: '16:00',
        arrival: '21:00',
        cabin: 'business'
      })
    ])
    const award2 = new Award({ engine: 'NH', fare: 'CS', quantity: 1 }, flight2, nhConfig)
    expect(() =>
      ingestParsedAwards(db, goodReqId, [award, award2], {
        failAfterFirstInsert: true
      })
    ).toThrow(/Simulated failure/)

    const afterRollback = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(afterRollback).toHaveLength(1)
    expect(afterRollback[0].segments[0].flight).toBe('NH860')

    // 2. Newer failed refresh retains prior good observation with original timestamp & warning
    const failedReqId = db.insertRequest({
      engine: 'NH',
      accountScope: 'default',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      returnDate: null,
      cabin: 'business',
      quantity: 1,
      assets: '{}',
      status: 'pending',
      capturedAt: failedTime
    })
    db.markRequestFailed(failedReqId, 'Unexpected login redirect', failedTime)

    const afterFailure = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(afterFailure).toHaveLength(1)
    expect(afterFailure[0].capturedAt).toBe(goodTime)
    expect(afterFailure[0].refreshWarning).toContain('Unexpected login redirect')

    // 3. Corrupt file during --force re-parse preserves existing awards on goodReqId
    fs.writeFileSync(`${jsonPath}.gz`, 'not-valid-gzip')
    const reparseSummary = parseRequestsFromDb(db, { force: true })
    expect(reparseSummary.failed.some((f) => f.requestId === goodReqId)).toBe(true)
    const afterCorrupt = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(afterCorrupt).toHaveLength(1)

    // 4. Newer valid empty observation supersedes older availability
    const emptyReqId = db.insertRequest({
      engine: 'NH',
      accountScope: 'default',
      partners: false,
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      returnDate: null,
      cabin: 'business',
      quantity: 1,
      assets: '{}',
      status: 'pending',
      capturedAt: newerEmptyTime
    })
    ingestParsedAwards(db, emptyReqId, [], { capturedAt: newerEmptyTime })

    const afterEmpty = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1
    })
    expect(afterEmpty).toHaveLength(0)
  })

  it('Review 08.4: handles >1,000 awards via chunked batch segment/offer loads with ordered segments', () => {
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    db.transaction(() => {
      for (let i = 0; i < 1050; i++) {
        db.insertAwardWithSegments(
          {
            engine: 'NH',
            partner: false,
            fromCity: 'HKG',
            toCity: 'HND',
            date: '2027-01-15',
            cabin: 'business',
            mixed: false,
            quantity: 1,
            fares: 'CS+'
          },
          [
            {
              position: 1,
              airline: 'NH',
              flight: 'NH854',
              fromCity: 'TPE',
              toCity: 'HND',
              date: '2027-01-15',
              departure: '17:00',
              arrival: '21:30'
            },
            {
              position: 0,
              airline: 'NH',
              flight: 'NH860',
              fromCity: 'HKG',
              toCity: 'TPE',
              date: '2027-01-15',
              departure: '13:00',
              arrival: '15:00'
            }
          ]
        )
      }
    })

    const t0 = performance.now()
    const results = db.searchAwards({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'oneway',
      quantity: 1,
      limit: 5000
    })
    const elapsedMs = performance.now() - t0

    expect(results).toHaveLength(1050)
    expect(results[0].segments.map((s) => s.position)).toEqual([0, 1])
    expect(results[1049].segments.map((s) => s.position)).toEqual([0, 1])
    expect(elapsedMs).toBeLessThan(3000)
  })
})
