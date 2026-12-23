import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { importOfflineCapture } from '../src/core/offlineImport.js'
import { ParserError } from '../src/core/Parser.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { FlightplanDb } from '../src/db/repository.js'
import '../src/engines/index.js'
import { createApp } from '../src/server/app.js'

const FIXTURES_DIR = path.resolve('tests/fixtures/nh')

describe('NHParser & Offline Pipeline (Milestone 5A)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-nh-'))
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

  it('parses NH HTML table with strict status matching, dateChange, aircraft ICAO, and exact=false', async () => {
    const html = fs.readFileSync(
      path.join(FIXTURES_DIR, 'nh-hkg-hnd-outbound.html'),
      'utf8'
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true
    })
    const results = new Results('NH', query, null)
    await results.saveHTML('outbound', html)

    expect(results.ok).toBe(true)
    const flights = results.flights
    expect(flights).toHaveLength(3)

    // Row 1: NH860 HKG->HND (First="Unavailable" ignored, Business="Available", Prem="Not Available" ignored, Econ="Waitlisted")
    const nh860 = flights.find((f) => f.segments[0].flight === 'NH860')!
    expect(nh860.segments[0].flight).toBe('NH860')
    expect(nh860.segments[0].aircraft).toBe('B789')
    expect(nh860.segments[0].fromCity).toBe('HKG')
    expect(nh860.segments[0].toCity).toBe('HND')
    expect(nh860.awards.map((a) => `${a.fare.code}:${a.waitlisted}:${a.exact}:${a.quantity}:${a.mileageCost}`)).toEqual([
      'CS:false:false:2:null',
      'YS:true:false:2:null'
    ])

    // Row 2: BR868 + NH854 across Mar 10 -> Mar 11 dateChange; unknown language/blank/unexpected text ignored
    const conn = flights.find((f) => f.segments[0].flight === 'BR868')!
    expect(conn.segments.map((s) => `${s.flight}:${s.date}:${s.aircraft}`)).toEqual([
      'BR868:2027-03-10:A333',
      'NH854:2027-03-11:B788'
    ])
    expect(conn.awards).toHaveLength(1)
    expect(conn.awards[0].fare.code).toBe('CS')
    expect(conn.awards[0].partner).toBe(true)
    expect(conn.awards[0].waitlisted).toBe(false)

    // Row 3: NH859 ("-" and "Sold Out" ignored)
    const nh859 = flights.find((f) => f.segments[0].flight === 'NH859')!
    expect(nh859.segments[0].aircraft).toBe('B77W')
    expect(nh859.awards.map((a) => `${a.fare.code}:${a.waitlisted}`)).toEqual([
      'FS:false',
      'CS:true'
    ])
  })

  it('parses NH JSON XHR fixture with mixed-cabin, mileage/fees, and Review 06 negative-status exclusion', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'nh-hkg-hnd-xhr.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true
    })
    const results = new Results('NH', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(1)
    const awards = results.flights[0].awards
    expect(awards).toHaveLength(2)

    expect(awards[0].fare.code).toBe('CS')
    expect(awards[0].mixedCabin).toBe(true)
    expect(awards[0].cabins).toEqual(['business', 'economy'])
    expect(awards[0].mileageCost).toBe(40000)
    expect(awards[0].fees).toBe('135.00 USD')
    expect(awards[0].exact).toBe(false)

    expect(awards[1].fare.code).toBe('YS')
    expect(awards[1].waitlisted).toBe(true)
  })

  it('Review 06: rejects Akamai error redirect, login page, unknown headers, and unexpected structures', async () => {
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 1
    })

    const badHtmlPages = [
      '<html><head><title>Error</title></head><body><h1>The requested service is temporarily unavailable</h1></body></html>',
      '<html><head><title>ANA Mileage Club Sign In</title></head><body>Please enter your AMC number to sign in.</body></html>',
      '<html><body><div>Unexpected layout</div></body></html>',
      '<table><tr class="fareGroup"><th>Space Class</th></tr></table>'
    ]

    for (const html of badHtmlPages) {
      const r = new Results('NH', query, null)
      await r.saveHTML('results', html)
      expect(r.flights).toEqual([])
      expect(r.ok).toBe(false)
      expect(r.error).toBeInstanceOf(ParserError)
    }

    const errJson = new Results('NH', query, null)
    await errJson.saveJSON('results', { error: 'Session expired' })
    expect(errJson.flights).toEqual([])
    expect(errJson.ok).toBe(false)
    expect(errJson.error).toBeInstanceOf(ParserError)
  })

  it('runs full offline E2E pipeline: import -> NHParser -> DB -> API/calendar + failed refresh protection + empty supersede', async () => {
    const dir = makeTempDir()
    const dataDir = path.join(dir, 'data')
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const htmlPath = path.join(FIXTURES_DIR, 'nh-hkg-hnd-outbound.html')
    const first = await importOfflineCapture(db, {
      engine: 'NH',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true,
      inputPath: htmlPath,
      capturedAt: '2027-03-01T10:00:00.000Z',
      dataDir
    })
    expect(first.skippedDuplicate).toBe(false)
    expect(first.awardsSaved).toBe(3)
    expect(first.offersSaved).toBe(5)

    // Repeat import is idempotent
    const repeat = await importOfflineCapture(db, {
      engine: 'NH',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true,
      inputPath: htmlPath,
      capturedAt: '2027-03-02T10:00:00.000Z',
      dataDir
    })
    expect(repeat.skippedDuplicate).toBe(true)
    expect(repeat.capturedAt).toBe('2027-03-01T10:00:00.000Z')

    // Failed refresh (Akamai error HTML) retains prior good observation with warning
    const errHtmlPath = path.join(dir, 'nh-error.html')
    fs.writeFileSync(
      errHtmlPath,
      '<html><body>The requested service is temporarily unavailable</body></html>'
    )
    await expect(
      importOfflineCapture(db, {
        engine: 'NH',
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-03-10',
        cabin: 'business',
        quantity: 2,
        partners: true,
        inputPath: errHtmlPath,
        capturedAt: '2027-03-03T10:00:00.000Z',
        dataDir
      })
    ).rejects.toThrow(/temporarily unavailable|service error/i)

    const app = createApp(db)
    const searchAfterFail = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-03-01',
      endDate: '2027-03-31',
      direction: 'oneway',
      quantity: '2',
      showWaitlisted: 'false'
    })
    expect(searchAfterFail.status).toBe(200)
    expect(searchAfterFail.body.items).toHaveLength(3)
    expect(searchAfterFail.body.items[0].capturedAt).toBe('2027-03-01T10:00:00.000Z')
    expect(searchAfterFail.body.items[0].refreshWarning).toBeTruthy()

    // Newer valid empty capture supersedes older availability
    await importOfflineCapture(db, {
      engine: 'NH',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true,
      inputPath: path.join(FIXTURES_DIR, 'nh-empty-outbound.html'),
      capturedAt: '2027-03-05T10:00:00.000Z',
      dataDir
    })

    const calAfterEmpty = await request(app).get('/api/calendar').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-03-01',
      endDate: '2027-03-31',
      direction: 'oneway',
      staleAfterHours: '8760'
    })
    expect(calAfterEmpty.status).toBe(200)
    expect(calAfterEmpty.body.totalMatchingAwards).toBe(0)
    expect(calAfterEmpty.body.coverage['2027-03-10'][0].state).toBe('checked-empty')
  })
})
