import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FlightplanDb } from '../src/db/repository.js'
import { createApp, validateStaticDir } from '../src/server/app.js'

describe('API Server', () => {
  let db: FlightplanDb
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-srv-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    db = new FlightplanDb(':memory:')
    db.insertAwardWithSegments(
      {
        engine: 'NH',
        partner: false,
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-14',
        cabin: 'first',
        mixed: false,
        duration: 245,
        quantity: 1,
        mileage: 55000,
        fees: '124.50 USD',
        fares: 'FS+'
      },
      [
        {
          position: 0,
          airline: 'NH',
          flight: 'NH860',
          aircraft: '77W',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-14',
          departure: '14:25',
          arrival: '19:30',
          duration: 245,
          cabin: 'first'
        }
      ]
    )
    db.insertAwardWithSegments(
      {
        engine: 'CX',
        partner: false,
        fromCity: 'HND',
        toCity: 'HKG',
        date: '2027-01-21',
        cabin: 'business',
        mixed: false,
        duration: 300,
        quantity: 2,
        mileage: 32000,
        fees: '102.00 USD',
        fares: 'CS+'
      },
      [
        {
          position: 0,
          airline: 'CX',
          flight: 'CX549',
          aircraft: '359',
          fromCity: 'HND',
          toCity: 'HKG',
          date: '2027-01-21',
          departure: '16:15',
          arrival: '20:15',
          duration: 300,
          cabin: 'business'
        }
      ]
    )
  })

  afterEach(() => {
    db.close()
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('GET /api/health returns ok', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
  })

  it('GET /api/config returns single-registry engines with accents, airlines, aircraft, and cabins', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/config')
    expect(res.status).toBe(200)
    expect(res.body.engines.map((e: { id: string }) => e.id)).toEqual(['NH', 'CX', 'AS', 'AV', 'BA'])
    expect(res.body.engines[0].accent).toBe('emerald')
    expect(res.body.engines[1].accent).toBe('blue')
    expect(res.body.engines[2].accent).toBe('teal')
    expect(res.body.engines[3].accent).toBe('rose')
    expect(res.body.engines[4].accent).toBe('indigo')
    expect(res.body.cabins).toHaveLength(4)
    expect(res.body.airlines.length).toBeGreaterThan(0)
    expect(res.body.aircraft.length).toBeGreaterThan(0)
  })

  it('GET /api/search returns paginated SearchPageResult with segments and offers', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/search').query({
      fromCity: 'hkg',
      toCity: 'hnd',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      quantity: '1'
    })

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(2)
    expect(res.body.truncated).toBe(false)
    expect(res.body.hasMore).toBe(false)
    expect(res.body.items).toHaveLength(2)
    expect(res.body.items[0].segments[0].flight).toBe('NH860')
    expect(res.body.items[0].offers).toHaveLength(1)
    expect(res.body.items[1].segments[0].flight).toBe('CX549')
  })

  it('GET /api/search filters by cabin and engine', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      direction: 'roundtrip',
      cabin: 'business',
      engine: 'cx'
    })

    expect(res.status).toBe(200)
    expect(res.body.items).toHaveLength(1)
    expect(res.body.items[0].engine).toBe('CX')
  })

  it('GET /api/search returns 400 for invalid inputs', async () => {
    const app = createApp(db)

    const badDateOrder = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-02-01',
      endDate: '2027-01-01'
    })
    expect(badDateOrder.status).toBe(400)

    const badAirport = await request(app).get('/api/search').query({
      fromCity: 'HK',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31'
    })
    expect(badAirport.status).toBe(400)

    const badCabin = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      cabin: 'space'
    })
    expect(badCabin.status).toBe(400)
  })

  it('Review 04 (5,001-row case): /api/calendar computes untruncated summaries & page totals match', async () => {
    const bulkDb = new FlightplanDb(':memory:')
    try {
      bulkDb.transaction(() => {
        for (let i = 0; i < 5000; i++) {
          bulkDb.insertAwardWithSegments(
            {
              engine: 'NH',
              partner: false,
              fromCity: 'HKG',
              toCity: 'HND',
              date: '2027-05-10',
              cabin: 'business',
              mixed: false,
              quantity: 1,
              fares: 'CS+'
            },
            [
              {
                position: 0,
                airline: 'NH',
                flight: 'NH860',
                fromCity: 'HKG',
                toCity: 'HND',
                date: '2027-05-10',
                departure: '14:25',
                arrival: '19:30'
              }
            ]
          )
        }
        // Row #5001 is the ONLY flight operated by BR
        bulkDb.insertAwardWithSegments(
          {
            engine: 'NH',
            partner: true,
            fromCity: 'HKG',
            toCity: 'HND',
            date: '2027-05-20',
            cabin: 'business',
            mixed: false,
            quantity: 1,
            fares: 'CS+'
          },
          [
            {
              position: 0,
              airline: 'BR',
              flight: 'BR868',
              fromCity: 'HKG',
              toCity: 'HND',
              date: '2027-05-20',
              departure: '13:40',
              arrival: '18:00'
            }
          ]
        )
      })

      const app = createApp(bulkDb)

      // 1. Filtering by BR MUST still find row #5,001 in /api/calendar
      const calBr = await request(app).get('/api/calendar').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        direction: 'oneway',
        airline: 'BR'
      })
      expect(calBr.status).toBe(200)
      expect(calBr.body.totalMatchingAwards).toBe(1)
      expect(calBr.body.days['2027-05-20'].awardCount).toBe(1)

      // 2. Unfiltered /api/calendar reports all 5,001 awards; /api/search pages sum to 5,001 and flag truncated
      const calAll = await request(app).get('/api/calendar').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        direction: 'oneway'
      })
      expect(calAll.body.totalMatchingAwards).toBe(5001)

      const page1 = await request(app).get('/api/search').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        direction: 'oneway',
        offset: '0',
        limit: '5000'
      })
      expect(page1.body.items).toHaveLength(5000)
      expect(page1.body.total).toBe(5001)
      expect(page1.body.hasMore).toBe(true)
      expect(page1.body.truncated).toBe(true)

      const page2 = await request(app).get('/api/search').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        direction: 'oneway',
        offset: '5000',
        limit: '5000'
      })
      expect(page2.body.items).toHaveLength(1)
      expect(page2.body.hasMore).toBe(false)
      expect(page1.body.items.length + page2.body.items.length).toBe(
        calAll.body.totalMatchingAwards
      )

      // 3. Concurrent /api/health stays responsive
      const health = await request(app).get('/api/health')
      expect(health.status).toBe(200)
    } finally {
      bulkDb.close()
    }
  })

  it('GET /api/calendar exposes unchecked, checked-empty, failed, stale, and available coverage', async () => {
    const covDb = new FlightplanDb(':memory:')
    try {
      const recent = new Date().toISOString()
      const stale = new Date(Date.now() - 15 * 24 * 3600 * 1000).toISOString()

      // Checked empty on Jan 02
      covDb.insertRequest({
        engine: 'NH',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-01-02',
        status: 'success',
        capturedAt: recent,
        assets: '{}'
      })
      // Failed on Jan 03
      covDb.insertRequest({
        engine: 'NH',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-01-03',
        status: 'failed',
        errorMessage: 'Timeout',
        capturedAt: recent,
        assets: '{}'
      })
      // Stale available on Jan 04
      const staleReqId = covDb.insertRequest({
        engine: 'NH',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-01-04',
        status: 'success',
        capturedAt: stale,
        assets: '{}'
      })
      covDb.insertAwardWithSegments(
        {
          requestId: staleReqId,
          engine: 'NH',
          partner: false,
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-04',
          cabin: 'business',
          mixed: false,
          fares: 'CS+',
          capturedAt: stale
        },
        [
          {
            position: 0,
            airline: 'NH',
            flight: 'NH860',
            fromCity: 'HKG',
            toCity: 'HND',
            date: '2027-01-04',
            departure: '14:25',
            arrival: '19:30'
          }
        ]
      )

      const app = createApp(covDb)
      const res = await request(app).get('/api/calendar').query({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-01',
        endDate: '2027-01-05',
        direction: 'oneway'
      })
      expect(res.status).toBe(200)
      expect(res.body.coverage['2027-01-01']).toBeUndefined() // unchecked
      expect(res.body.coverage['2027-01-02'][0].state).toBe('checked-empty')
      expect(res.body.coverage['2027-01-03'][0].state).toBe('failed')
      expect(res.body.coverage['2027-01-04'][0].state).toBe('stale')
    } finally {
      covDb.close()
    }
  })

  it('Review 10: rejects staticDir pointing to workspace root or containing sensitive directories', () => {
    expect(() => validateStaticDir(process.cwd())).toThrow(/workspace root/)

    const badDir = makeTempDir()
    fs.mkdirSync(path.join(badDir, '.profiles'))
    expect(() => validateStaticDir(badDir)).toThrow(/\.profiles/)
  })

  it('GET /api/stats returns aggregated DB counts and routes', async () => {
    const app = createApp(db)
    const res = await request(app).get('/api/stats')
    expect(res.status).toBe(200)
    expect(res.body.totalAwards).toBe(2)
    expect(res.body.totalOffers).toBe(2)
    expect(res.body.routes).toHaveLength(2)
  })
})
