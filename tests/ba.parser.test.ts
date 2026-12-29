import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { scanFixtureBuffer } from '../src/core/fixtureSanitizer.js'
import { importOfflineCapture } from '../src/core/offlineImport.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { resolveLiveTargetsForEngine } from '../src/data/metros.js'
import { FlightplanDb } from '../src/db/repository.js'
import { baConfig } from '../src/engines/ba/index.js'
import {
  buildBaQuoteKey,
  extractBaSegmentRbds,
  parseBaPriceText
} from '../src/engines/ba/parser.js'
import '../src/engines/index.js'

const FIXTURES_DIR = path.resolve('tests/fixtures/ba')

describe('BAParser (British Airways Club 2026)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-ba-'))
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

  it('parses Avios + cash price strings per-passenger and extracts multi-segment RBDs', () => {
    const q1 = parseBaPriceText('88000 Avios + 5,827.74 HKD', 1)!
    expect(q1.avios).toBe(88000)
    expect(q1.feesText).toBe('5827.74 HKD')

    const q2 = parseBaPriceText('176,000 Avios + 11,655.48 HKD', 2)!
    expect(q2.avios).toBe(88000)
    expect(q2.feesText).toBe('5827.74 HKD')

    const gbp = parseBaPriceText('30,000 Avios + £150.00', 1)!
    expect(gbp.avios).toBe(30000)
    expect(gbp.feesText).toBe('150 GBP')

    expect(
      extractBaSegmentRbds('BA0302XWednesday 10 March 2027AA0043TWednesday 10 March 2027')
    ).toEqual(['X', 'T'])
  })

  it('parses direct, partner, mixed-cabin connecting, overnight lagDays, exact seat badges, and quote sidecars', async () => {
    const html = fs.readFileSync(path.join(FIXTURES_DIR, 'ba-lon-nyc-2026.html'), 'utf8')
    const query = new Query({
      fromCity: 'LON',
      toCity: 'NYC',
      departDate: '2027-03-10',
      quantity: 1,
      partners: true
    })

    const results = new Results('BA', query, null)
    await results.saveJSON('quotes', {
      byKey: {
        [buildBaQuoteKey({
          carriers: ['BA'],
          airports: ['LHR', 'JFK'],
          offPeak: true,
          baCabinCode: 'M'
        })]: parseBaPriceText('30000 Avios + 1,050.00 HKD', 1),
        [buildBaQuoteKey({
          carriers: ['AA'],
          airports: ['LHR', 'JFK'],
          offPeak: false,
          baCabinCode: 'C'
        })]: parseBaPriceText('77250 Avios + 4,900.50 HKD', 1)
      }
    })
    await results.saveHTML('results', html)

    expect(results.ok).toBe(true)
    const flights = results.flights
    expect(flights).toHaveLength(4)

    // 1. Direct BA117 (LHR -> JFK, OFF-PEAK): M has 1 LEFT exact + sidecar quote, W has exact=false, C picks inline checked #priceDetails quote
    const ba117 = flights.find((f) => f.segments[0].flight === 'BA117')!
    expect(ba117.stops).toBe(0)
    expect(ba117.awards.map((a) => `${a.fare.code}:${a.mileageCost}:${a.fees}:${a.quantity}:${a.exact}`)).toEqual([
      'YS:30000:1050 HKD:1:true',
      'WS:null:null:1:false',
      'CS:88000:5827.74 HKD:1:false'
    ])
    expect(ba117.awards[0].partner).toBe(false)

    // 2. Direct partner AA101 (LHR -> JFK, Peak): 7 LEFT exact, Business gets sidecar quote (CF peak)
    const aa101 = flights.find((f) => f.segments[0].flight === 'AA101')!
    expect(aa101.awards.map((a) => `${a.fare.code}:${a.mileageCost}:${a.fees}:${a.quantity}:${a.exact}`)).toEqual([
      'YF:null:null:7:true',
      'CF:77250:4900.50 HKD:7:true'
    ])
    expect(aa101.awards[0].partner).toBe(true)

    // 3. Connecting BA302 + AA43: mixed-cabin W (`Euro Traveller` + `Premium Economy` -> headline `premium`), Business Not Available skipped
    const mixedBaAa = flights.find((f) => f.segments[0].flight === 'BA302')!
    expect(mixedBaAa.stops).toBe(1)
    expect(mixedBaAa.segments[0].bookingCode).toBe('X')
    expect(mixedBaAa.segments[1].bookingCode).toBe('T')
    expect(mixedBaAa.awards).toHaveLength(1)
    expect(mixedBaAa.awards[0].fare.code).toBe('WF')
    expect(mixedBaAa.awards[0].mixedCabin).toBe(true)
    expect(mixedBaAa.awards[0].cabins).toEqual(['economy', 'premium'])

    // 4. Connecting overnight partner EI151 + EI105 (LCY -> DUB -> EWR): seg[1] lagDays=1, mixed-cabin C (`Economy` + `Business` -> headline `business`), 4 LEFT exact
    const ei = flights.find((f) => f.segments[0].flight === 'EI151')!
    expect(ei.segments[1].flight).toBe('EI105')
    expect(ei.segments[1].lagDays).toBe(1)
    expect(ei.awards).toHaveLength(1)
    expect(ei.awards[0].fare.code).toBe('CS')
    expect(ei.awards[0].mixedCabin).toBe(true)
    expect(ei.awards[0].cabins).toEqual(['economy', 'business'])
    expect(ei.awards[0].quantity).toBe(4)
    expect(ei.awards[0].exact).toBe(true)

    // Verify `partners: false` filters out AA, BA+AA, and EI while retaining BA117
    const ownOnly = new Results(
      'BA',
      new Query({
        fromCity: 'LON',
        toCity: 'NYC',
        departDate: '2027-03-10',
        quantity: 1,
        partners: false
      }),
      null
    )
    await ownOnly.saveHTML('results', html)
    expect(ownOnly.flights.map((f) => f.segments[0].flight)).toEqual(['BA117'])
  })

  it('returns empty flights on BA no-availability HTML and compresses live-verified LON/NYC/TYO metros', async () => {
    const emptyHtml = fs.readFileSync(
      path.join(FIXTURES_DIR, 'ba-no-availability-2026.html'),
      'utf8'
    )
    const results = new Results(
      'BA',
      new Query({ fromCity: 'LON', toCity: 'TYO', departDate: '2027-03-10', quantity: 1 }),
      null
    )
    await results.saveHTML('results', emptyHtml)
    expect(results.ok).toBe(true)
    expect(results.flights).toEqual([])

    expect(resolveLiveTargetsForEngine(['HND', 'NRT'], baConfig.supportedMetros).liveTargets).toEqual([
      'TYO'
    ])
    expect(resolveLiveTargetsForEngine(['LON'], baConfig.supportedMetros).liveTargets).toEqual([
      'LON'
    ])
    expect(
      resolveLiveTargetsForEngine(['JFK', 'EWR', 'LGA'], baConfig.supportedMetros).liveTargets
    ).toEqual(['NYC'])
  })

  it('supports E2E offline HTML import into SQLite and passes fixture sanitizer checks', async () => {
    const fixturePath = path.join(FIXTURES_DIR, 'ba-lon-nyc-2026.html')
    expect(scanFixtureBuffer(fs.readFileSync(fixturePath), fixturePath)).toEqual([])

    const dir = makeTempDir()
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const imported = await importOfflineCapture(db, {
      engine: 'BA',
      fromCity: 'LON',
      toCity: 'NYC',
      departDate: '2027-03-10',
      quantity: 1,
      partners: true,
      inputPath: fixturePath,
      dataDir: dir
    })

    expect(imported.skippedDuplicate).toBe(false)
    expect(imported.awardsSaved).toBe(4)

    const page = db.searchAwardsPage({
      fromCity: 'LON',
      toCity: 'NYC',
      startDate: '2027-03-10',
      endDate: '2027-03-10',
      direction: 'oneway',
      quantity: 1,
      engines: ['BA']
    })
    expect(page.total).toBe(4)
    expect(page.items.some((a) => a.segments[0]?.flight === 'BA117')).toBe(true)
    expect(page.items.some((a) => a.segments[0]?.flight === 'EI151')).toBe(true)
  })
})
