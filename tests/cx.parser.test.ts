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

const FIXTURES_DIR = path.resolve('tests/fixtures/cx')

describe('CXParser & Offline Pipeline (Milestone 6A)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-cx-'))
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

  it('parses direct pageBom with terminal resolution, E/R non-summing, waitlists, partner exclusions, and 3-segment legs', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-hkg-hnd-direct-availability.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      partners: true
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    const flights = results.flights
    expect(flights).toHaveLength(5)

    // 1. CX548 direct HKG -> HND
    const cx548 = flights.find((f) => f.segments[0].flight === 'CX548')!
    expect(cx548.segments[0].fromCity).toBe('HKG')
    expect(cx548.segments[0].toCity).toBe('HND')
    expect(cx548.segments[0].aircraft).toBe('A359')
    expect(cx548.segments[0].date).toBe('2027-03-10')
    expect(cx548.awards.map((a) => `${a.fare.code}:${a.quantity}:${a.exact}:${a.mileageCost}`)).toEqual([
      'FS:1:true:null',
      'CS:2:true:null',
      'WS:4:true:null',
      'YS:6:true:null'
    ])

    // 2. CX542: B is waitlisted on CX metal (quantity=2 from query, exact=false), E=3 & R=2 -> max(3,2)=3 (NOT 5)
    const cx542 = flights.find((f) => f.segments[0].flight === 'CX542')!
    expect(cx542.segments[0].aircraft).toBe('B77W')
    const cx542Bus = cx542.awards.find((a) => a.fare.code === 'CS')!
    expect(cx542Bus.waitlisted).toBe(true)
    expect(cx542Bus.exact).toBe(false)
    expect(cx542Bus.quantity).toBe(2)

    const cx542Eco = cx542.awards.find((a) => a.fare.code === 'YS')!
    expect(cx542Eco.waitlisted).toBe(false)
    expect(cx542Eco.exact).toBe(true)
    expect(cx542Eco.quantity).toBe(3)

    // 3. JL026 -> JL503 partner 2-seg: B=min(4,2)=2, F partner waitlist excluded, N missing leg2 excluded
    const jlPair = flights.find((f) => f.segments[0].flight === 'JL026')!
    expect(jlPair.segments.map((s) => `${s.flight}:${s.fromCity}->${s.toCity}`)).toEqual([
      'JL026:HKG->HND',
      'JL503:HND->CTS'
    ])
    expect(jlPair.awards).toHaveLength(1)
    expect(jlPair.awards[0].fare.code).toBe('CS')
    expect(jlPair.awards[0].partner).toBe(true)
    expect(jlPair.awards[0].quantity).toBe(2)
    expect(jlPair.awards[0].exact).toBe(true)

    // 4. 3-segment CX506 -> JL113 -> JL509: min(5, 3, 4) = 3
    const threeSeg = flights.find((f) => f.segments[0].flight === 'CX506')!
    expect(threeSeg.segments).toHaveLength(3)
    expect(threeSeg.awards).toHaveLength(1)
    expect(threeSeg.awards[0].fare.code).toBe('YS')
    expect(threeSeg.awards[0].quantity).toBe(3)
    expect(threeSeg.awards[0].partner).toBe(true)

    // 5. CX549 -> CX550 (CX metal): B open+X excluded; E open(2)+L(waitlist) -> waitlisted
    const cxViaKix = flights.find((f) => f.segments[0].flight === 'CX549')!
    expect(cxViaKix.awards).toHaveLength(1)
    expect(cxViaKix.awards[0].fare.code).toBe('YS')
    expect(cxViaKix.awards[0].waitlisted).toBe(true)
    expect(cxViaKix.awards[0].exact).toBe(false)
    expect(cxViaKix.awards[0].partner).toBe(false)
  })

  it('parses double-encoded pageBom arrays and milesInfo across STD and PT1 tiers', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-double-encoded-pagebom.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 1
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(1)
    const awards = results.flights[0].awards
    expect(awards.map((a) => `${a.fare.code}:${a.fare.saver}:${a.quantity}:${a.mileageCost}:${a.pricingBasis}`)).toEqual([
      'CS:true:2:32000:per_passenger',
      'C1:false:4:50000:per_passenger'
    ])
  })

  it('Review 06: rejects error payloads, unknown cabin codes, and unknown status strings without yielding open inventory', async () => {
    const baseQuery = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 1
    })

    const errorCases: Array<{ name: string; payload: unknown }> = [
      {
        name: 'isContainingErrors',
        payload: {
          modelObject: {
            isContainingErrors: true,
            messages: [{ text: 'Session expired' }]
          }
        }
      },
      {
        name: 'step Error',
        payload: {
          modelObject: {
            step: 'Error',
            messages: [{ subText: 'Access denied' }]
          }
        }
      },
      {
        name: 'missing bounds',
        payload: { modelObject: {} }
      },
      {
        name: 'unknown cabin code',
        payload: {
          modelObject: {
            availabilities: {
              upsell: {
                bounds: [
                  {
                    flights: [
                      {
                        segments: [
                          {
                            originLocation: 'A_HKG',
                            destinationLocation: 'A_HND',
                            destinationDate: 1804686600000,
                            flightIdentifier: {
                              marketingAirline: 'CX',
                              flightNumber: '548',
                              originDate: 1804668000000
                            },
                            cabins: { Z: { code: 'Z', status: '2' } }
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            }
          }
        }
      },
      {
        name: 'unknown status string',
        payload: {
          modelObject: {
            availabilities: {
              upsell: {
                bounds: [
                  {
                    flights: [
                      {
                        segments: [
                          {
                            originLocation: 'A_HKG',
                            destinationLocation: 'A_HND',
                            destinationDate: 1804686600000,
                            flightIdentifier: {
                              marketingAirline: 'CX',
                              flightNumber: '548',
                              originDate: 1804668000000
                            },
                            cabins: { B: { code: 'B', status: 'available' } }
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            }
          }
        }
      }
    ]

    for (const tc of errorCases) {
      const r = new Results('CX', baseQuery, null)
      await r.saveJSON('results', tc.payload)
      expect(r.flights, `Expected empty flights for ${tc.name}`).toEqual([])
      expect(r.ok, `Expected ParserError for ${tc.name}`).toBe(false)
      expect(r.error).toBeInstanceOf(ParserError)
    }
  })

  it('runs full offline E2E pipeline: import -> CXParser -> SQLite -> API search/calendar + idempotency + empty supersede', async () => {
    const dir = makeTempDir()
    const dataDir = path.join(dir, 'data')
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const fixturePath = path.join(FIXTURES_DIR, 'cx-double-encoded-pagebom.json')
    const first = await importOfflineCapture(db, {
      engine: 'CX',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      inputPath: fixturePath,
      capturedAt: '2027-03-01T10:00:00.000Z',
      dataDir
    })
    expect(first.skippedDuplicate).toBe(false)
    expect(first.awardsSaved).toBe(1)
    expect(first.offersSaved).toBe(2)

    // Repeat import is idempotent
    const repeat = await importOfflineCapture(db, {
      engine: 'CX',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      inputPath: fixturePath,
      capturedAt: '2027-03-02T10:00:00.000Z',
      dataDir
    })
    expect(repeat.skippedDuplicate).toBe(true)
    expect(repeat.capturedAt).toBe('2027-03-01T10:00:00.000Z')

    const app = createApp(db)
    const searchRes = await request(app).get('/api/search').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-03-01',
      endDate: '2027-03-31',
      direction: 'oneway',
      quantity: '3'
    })
    expect(searchRes.status).toBe(200)
    // Only C1 (4 seats) matches quantity=3; CS (2 seats) is filtered out at offer level
    expect(searchRes.body.items).toHaveLength(1)
    expect(searchRes.body.items[0].offers).toHaveLength(1)
    expect(searchRes.body.items[0].offers[0].fareCode).toBe('C1')
    expect(searchRes.body.items[0].offers[0].mileage).toBe(50000)

    // Newer valid empty capture supersedes prior availability and marks date checked-empty
    const emptyPath = path.join(FIXTURES_DIR, 'cx-empty-availability.json')
    await importOfflineCapture(db, {
      engine: 'CX',
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-03-10',
      cabin: 'business',
      quantity: 2,
      inputPath: emptyPath,
      capturedAt: '2027-03-05T10:00:00.000Z',
      dataDir
    })

    const calRes = await request(app).get('/api/calendar').query({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-03-01',
      endDate: '2027-03-31',
      direction: 'oneway',
      staleAfterHours: '8760'
    })
    expect(calRes.status).toBe(200)
    expect(calRes.body.totalMatchingAwards).toBe(0)
    expect(calRes.body.coverage['2027-03-10'][0].state).toBe('checked-empty')
  })

  it('parses 2026 CALENDAR multi-cabin mode with associations.lsa, taxes, waitlists, and multi-seg milesInfo', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-calendar-multicabin-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'NRT',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(2)

    const cx524 = results.flights[0]
    expect(cx524.segments[0].flight).toBe('CX524')
    expect(cx524.awards.map((a) => `${a.fare.code}:${a.quantity}:${a.exact}:${a.mileageCost}:${a.fees}:${a.pricingBasis}`)).toEqual([
      'CS:5:true:33000:1057 HKD:per_passenger',
      'WS:3:true:23000:1057 HKD:per_passenger',
      'YS:7:true:13000:1057 HKD:per_passenger'
    ])

    const cx488 = results.flights[1]
    expect(cx488.segments.map((s) => s.flight)).toEqual(['CX488', 'CX450'])
    const cs = cx488.awards.find((a) => a.fare.code === 'CS')!
    expect(cs.waitlisted).toBe(true)
    expect(cs.exact).toBe(false)
    expect(cs.mileageCost).toBe(33000)
    expect(cs.fees).toBe('980 HKD')

    const ys = cx488.awards.find((a) => a.fare.code === 'YS')!
    expect(ys.waitlisted).toBe(false)
    expect(ys.exact).toBe(true)
    expect(ys.quantity).toBe(4)
    expect(ys.mileageCost).toBe(13000)
  })

  it('deduplicates 2026 CALENDAR Return paired associations and extracts per-pax ADT taxes', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-calendar-return-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TPE',
      departDate: '2027-05-04',
      returnDate: '2027-05-08',
      cabin: 'business',
      quantity: 2
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(2)

    const outFlight = results.flights[0]
    expect(outFlight.segments[0].flight).toBe('CX494')
    expect(outFlight.awards).toHaveLength(1)
    expect(outFlight.awards[0].fare.code).toBe('CS')
    expect(outFlight.awards[0].quantity).toBe(8)
    expect(outFlight.awards[0].fees).toBe('682 HKD')
    expect(outFlight.awards[0].mileageCost).toBe(16000)
    expect(outFlight.awards[0].pricingBasis).toBe('per_passenger')

    const inFlight = results.flights[1]
    expect(inFlight.segments[0].flight).toBe('CX479')
    expect(inFlight.awards).toHaveLength(1)
    expect(inFlight.awards[0].fare.code).toBe('YS')
    expect(inFlight.awards[0].quantity).toBe(9)
    expect(inFlight.awards[0].fees).toBe('682 HKD')
    expect(inFlight.awards[0].mileageCost).toBe(9000)
  })

  it('parses 2026 CALENDAR mixed-carrier partner flights and positive/negative dateline lagDays', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-calendar-partner-dateline-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'LHR',
      toCity: 'HKG',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1,
      partners: true
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(2)

    const baCx = results.flights.find((f) => f.segments[0].flight === 'BA1358')!
    expect(baCx.segments.map((s) => `${s.flight}:${s.fromCity}->${s.toCity}:${s.lagDays}`)).toEqual([
      'BA1358:LHR->MAN:0',
      'CX216:MAN->HKG:1'
    ])
    expect(baCx.awards[0].partner).toBe(true)
    expect(baCx.awards[0].mileageCost).toBe(93000)
    expect(baCx.awards[0].fees).toBe('4383 HKD')

    const cx872 = results.flights.find((f) => f.segments[0].flight === 'CX872')!
    expect(cx872.segments[0].flight).toBe('CX872')
    expect(cx872.segments[0].toCity).toBe('SFO')
    expect(cx872.segments[0].lagDays).toBe(-1)
    expect(cx872.awards[0].fare.code).toBe('WS')
    expect(cx872.awards[0].mileageCost).toBe(50000)
  })

  it('handles 2026 SCHEDULE_DRIVEN status C (Closed) and WARNING 5003 without throwing ParserError', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'cx-schedule-driven-closed-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'LHR',
      departDate: '2027-05-04',
      cabin: 'business',
      quantity: 1
    })
    const results = new Results('CX', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(1)
    expect(results.flights[0].segments[0].flight).toBe('CX251')
    expect(results.flights[0].awards).toHaveLength(1)
    expect(results.flights[0].awards[0].fare.code).toBe('YS')
    expect(results.flights[0].awards[0].quantity).toBe(9)
    expect(results.flights[0].awards[0].mileageCost).toBe(27000)
  })
})
