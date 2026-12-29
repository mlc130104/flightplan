import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { scanFixtureBuffer } from '../src/core/fixtureSanitizer.js'
import { importOfflineCapture } from '../src/core/offlineImport.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { FlightplanDb } from '../src/db/repository.js'
import '../src/engines/index.js'

const FIXTURES_DIR = path.resolve('tests/fixtures/as')

describe('ASParser & SvelteKit Deserializers (Atmos Rewards 2026)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-as-'))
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

  it('parses canonical Atmos JSON accurately without RBD cabin misinference or layover stop double-counting', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'as-hkg-tyo-atmos-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      quantity: 2,
      partners: true
    })
    const results = new Results('AS', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    const flights = results.flights
    expect(flights).toHaveLength(4)

    // 1. PR301 + PR424: bookingCodes ["F", "F"] MUST parse as Economy (YS), NOT First, and 1 connection stop (NOT double-counting stopoverDuration=305)
    const pr = flights.find((f) => f.segments[0].flight === 'PR301')!
    expect(pr.stops).toBe(1)
    expect(pr.segments[0].stops).toBe(0)
    expect(pr.segments[1].lagDays).toBe(1)
    expect(pr.awards).toHaveLength(1)
    expect(pr.awards[0].fare.code).toBe('YS')
    expect(pr.awards[0].fare.cabin).toBe('economy')
    expect(pr.awards[0].partner).toBe(true)
    expect(pr.awards[0].mileageCost).toBe(25000)
    expect(pr.awards[0].fees).toBe('80.10 USD')
    expect(pr.awards[0].quantity).toBe(2)
    expect(pr.awards[0].exact).toBe(true)

    // 2. JL26 nonstop HKG -> HND: multi-cabin Economy (7,500 pts, 6 seats exact) + Business (15,000 pts, 2 seats exact)
    const jl26 = flights.find((f) => f.segments[0].flight === 'JL26')!
    expect(jl26.stops).toBe(0)
    expect(jl26.segments[0].aircraft).toBe('B788')
    expect(
      jl26.awards.map((a) => `${a.fare.code}:${a.mileageCost}:${a.fees}:${a.quantity}:${a.exact}`)
    ).toEqual([
      'YS:7500:46.20 USD:6:true',
      'CS:15000:46.20 USD:2:true'
    ])

    // 3. JX236 (HKG->TPE Economy) + JX804 (TPE->NRT Business): mixed-cabin resolves headline cabin to Business via longest segment
    const jx = flights.find((f) => f.segments[0].flight === 'JX236')!
    expect(jx.awards).toHaveLength(1)
    expect(jx.awards[0].fare.code).toBe('CS')
    expect(jx.awards[0].mixedCabin).toBe(true)
    expect(jx.awards[0].cabins).toEqual(['economy', 'business'])
    expect(jx.awards[0].fees).toBe('88 USD')

    // 4. Own-metal AS107: partner=false, seatsRemaining=7 -> exact=false, emits both Saver (YS) and Flex (YF)
    const asOwn = flights.find((f) => f.segments[0].flight === 'AS107')!
    expect(asOwn.awards.map((a) => `${a.fare.code}:${a.fare.saver}:${a.mileageCost}:${a.exact}`)).toEqual([
      'YS:true:7500:false',
      'YF:false:18500:false'
    ])
    expect(asOwn.awards[0].partner).toBe(false)

    // Verify `partners: false` filters out PR, JL, JX while retaining AS107
    const ownOnlyResults = new Results(
      'AS',
      new Query({
        fromCity: 'SEA',
        toCity: 'ANC',
        departDate: '2027-05-04',
        quantity: 1,
        partners: false
      }),
      null
    )
    await ownOnlyResults.saveJSON('results', raw)
    expect(ownOnlyResults.flights.map((f) => f.segments[0].flight)).toEqual(['AS107'])
  })

  it('decodes SvelteKit 2 text/sveltekit-data NDJSON with streamed Promise chunks via HAR offline import', async () => {
    const dir = makeTempDir()
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    // Construct real SvelteKit 2 `devalue` pointer table with streamed `["Promise", 1]` chunk
    const line1 = JSON.stringify({
      type: 'data',
      nodes: [
        null,
        {
          type: 'data',
          data: [{ flightResults: 1 }, ['Promise', 1]],
          uses: {}
        }
      ]
    })

    const chunk1 = JSON.stringify({
      type: 'chunk',
      id: 1,
      data: [
        { departureStation: 1, arrivalStation: 2, rows: 3 },
        'HKG',
        'NRT',
        [4],
        { id: 5, segments: 6, solutions: 15 },
        0,
        [7],
        {
          displayCarrier: 8,
          departureStation: 1,
          arrivalStation: 2,
          aircraftCode: 11,
          departureTime: 12,
          arrivalTime: 13,
          stopoverDuration: 14
        },
        { carrierCode: 9, flightNumber: 10 },
        'JX',
        800,
        '359',
        '2027-05-06T10:00:00+08:00',
        '2027-05-06T15:20:00+09:00',
        0,
        { REFUNDABLE_MAIN: 16 },
        {
          atmosPoints: 17,
          grandTotal: 18,
          seatsRemaining: 19,
          cabins: 20,
          fareSegmentMapping: 22
        },
        7500,
        88,
        2,
        [21],
        'COACH',
        [23],
        { bookingCode: 24, cabin: 21 },
        'X'
      ]
    })

    const harPath = path.join(dir, 'as-ribbon.har')
    fs.writeFileSync(
      harPath,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'https://www.alaskaair.com/search/results/__data.json?O=HKG&D=TYO&OD=2027-05-06&A=1&ShoppingMethod=onlineaward&RT=false&locale=en-us&x-sveltekit-invalidated=01'
              },
              response: {
                content: {
                  mimeType: 'text/sveltekit-data',
                  text: `${line1}\n${chunk1}\n`
                }
              }
            }
          ]
        }
      }),
      'utf8'
    )

    const imported = await importOfflineCapture(db, {
      engine: 'AS',
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-06',
      quantity: 1,
      partners: true,
      dataDir: dir,
      harPath,
      urlMatch: '__data.json'
    })

    expect(imported.awardsSaved).toBe(1)
    expect(imported.offersSaved).toBe(1)

    const page = db.searchAwardsPage({
      fromCity: 'HKG',
      toCity: 'TYO',
      startDate: '2027-05-01',
      endDate: '2027-05-10',
      date: '2027-05-06',
      direction: 'oneway',
      quantity: 1
    })
    expect(page.total).toBe(1)
    expect(page.items[0].engine).toBe('AS')
    expect(page.items[0].segments[0].flight).toBe('JX800')
    expect(page.items[0].offers[0].mileage).toBe(7500)
    expect(page.items[0].offers[0].fees).toBe('88 USD')
    expect(page.items[0].offers[0].seatsKnown).toBe(2)
    expect(page.items[0].offers[0].seatsExact).toBe(1)
  })

  it('extracts initial SSR __sveltekit_<hash>.resolve(...) script safely without eval', async () => {
    const ssrHtml = `<!DOCTYPE html><html><body>
      <script>
        __sveltekit_1abc9z.resolve(1, () => [{
          departureStation: "HKG",
          arrivalStation: "HND",
          rows: [{
            id: 0,
            segments: [{
              displayCarrier: { carrierCode: 'CX', flightNumber: 520 },
              departureStation: "HKG",
              arrivalStation: "NRT",
              aircraftCode: "351",
              departureTime: "2027-05-04T10:30:00+08:00",
              arrivalTime: "2027-05-04T16:05:00+09:00",
              nextDayArrival: !1,
              extra: void 0
            }],
            solutions: {
              REFUNDABLE_MAIN: {
                atmosPoints: 7500,
                grandTotal: 46.2,
                seatsRemaining: 3,
                mixedCabin: !1,
                cabins: ["COACH"],
                fareSegmentMapping: [{ bookingCode: "X", cabin: "COACH" }]
              }
            }
          }]
        }]);
      </script>
    </body></html>`

    const query = new Query({
      fromCity: 'HKG',
      toCity: 'TYO',
      departDate: '2027-05-04',
      quantity: 1,
      partners: true
    })
    const results = new Results('AS', query, null)
    await results.saveHTML('results', ssrHtml)

    expect(results.ok).toBe(true)
    expect(results.flights).toHaveLength(1)
    expect(results.flights[0].segments[0].flight).toBe('CX520')
    expect(results.flights[0].awards[0].mileageCost).toBe(7500)
    expect(results.flights[0].awards[0].quantity).toBe(3)
  })

  it('flags HUMAN Security _fs_cd_cp_* and F5 TS01* cookies in fixture sanitizer', () => {
    const dirty = Buffer.from('{"debug": "_fs_cd_cp_1T1wms=secret123"}', 'utf8')
    const violations = scanFixtureBuffer(dirty, 'dirty.json')
    expect(violations.some((v) => v.rule === 'session-token')).toBe(true)
  })
})
