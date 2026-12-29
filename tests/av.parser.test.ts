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
import { avConfig } from '../src/engines/av/index.js'
import { isGatedLifemilesPlusProduct } from '../src/engines/av/parser.js'
import '../src/engines/index.js'

const FIXTURES_DIR = path.resolve('tests/fixtures/av')

describe('AVParser (Avianca LifeMiles 2026)', () => {
  const tempDirs: string[] = []
  const dbs: FlightplanDb[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-av-'))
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

  it('filters gated lifemiles+ fares (AD/SD/DD/RD) while preserving public AP/ST/SR/DY fares and per-pax 2-adult pricing', async () => {
    expect(isGatedLifemilesPlusProduct({ pricingType: 'AD' })).toBe(true)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'SD' })).toBe(true)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'DD' })).toBe(true)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'RD' })).toBe(true)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'AP' })).toBe(false)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'ST' })).toBe(false)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'SR' })).toBe(false)
    expect(isGatedLifemilesPlusProduct({ pricingType: 'DY' })).toBe(false)

    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'av-bog-jfk-2pax-2026.json'), 'utf8')
    )
    const query = new Query({
      fromCity: 'BOG',
      toCity: 'JFK',
      departDate: '2027-01-20',
      quantity: 2,
      partners: true
    })
    const results = new Results('AV', query, null)
    await results.saveJSON('results', raw)

    expect(results.ok).toBe(true)
    const flights = results.flights
    expect(flights).toHaveLength(4)

    // 1. AV210 nonstop: ST public fares kept (16,490 / 20,180 / 33,510), SD lifemiles+ (14,840 / 30,150) excluded, per-pax tax 138.19 USD (NOT 276.38!)
    const av210 = flights.find((f) => f.segments[0].flight === 'AV210')!
    expect(av210.stops).toBe(0)
    expect(av210.awards.map((a) => `${a.fare.code}:${a.mileageCost}:${a.fees}:${a.quantity}:${a.exact}`)).toEqual([
      'YS:16490:138.19 USD:3:true',
      'YF:20180:138.19 USD:3:true',
      'CS:33510:138.19 USD:3:true'
    ])
    expect(av210.awards[0].partner).toBe(false)
    expect(av210.awards[0].pricingBasis).toBe('per_passenger')

    // 2. AV9232 + AV42 overnight connecting: DY public fares kept (40,310 / 64,000), DD excluded, seg[1] lagDays=1, min(6,4)=4 seats in Business
    const conn = flights.find((f) => f.segments[0].flight === 'AV9232')!
    expect(conn.stops).toBe(1)
    expect(conn.segments).toHaveLength(2)
    expect(conn.segments[0].lagDays).toBe(0)
    expect(conn.segments[1].flight).toBe('AV42')
    expect(conn.segments[1].lagDays).toBe(1)
    expect(conn.awards.map((a) => `${a.fare.code}:${a.mileageCost}:${a.fees}:${a.quantity}`)).toEqual([
      'YF:40310:147.19 USD:5',
      'CF:64000:147.19 USD:4'
    ])

    // 3. BR892 nonstop partner without flightsDetail: AP 8,230 kept (AD 7,400 excluded), partner=true
    const br = flights.find((f) => f.segments[0].flight === 'BR892')!
    expect(br.stops).toBe(0)
    expect(br.awards).toHaveLength(1)
    expect(br.awards[0].partner).toBe(true)
    expect(br.awards[0].mileageCost).toBe(8230)
    expect(br.awards[0].fees).toBe('45.30 USD')
    expect(br.awards[0].quantity).toBe(6)
    expect(br.awards[0].exact).toBe(true)

    // 4. BR852 + NH854 mixed-cabin connecting partner: resolves headline cabin to Business via longest segment & min(4,2)=2 seats
    const mixed = flights.find((f) => f.segments[0].flight === 'BR852')!
    expect(mixed.stops).toBe(1)
    expect(mixed.awards).toHaveLength(1)
    expect(mixed.awards[0].fare.code).toBe('CS')
    expect(mixed.awards[0].mixedCabin).toBe(true)
    expect(mixed.awards[0].cabins).toEqual(['economy', 'business'])
    expect(mixed.awards[0].quantity).toBe(2)

    // Verify `partners: false` filters out BR892 and BR852+NH854 while retaining AV own-metal
    const ownOnly = new Results(
      'AV',
      new Query({
        fromCity: 'BOG',
        toCity: 'JFK',
        departDate: '2027-01-20',
        quantity: 2,
        partners: false
      }),
      null
    )
    await ownOnly.saveJSON('results', raw)
    expect(ownOnly.flights.map((f) => f.segments[0].flight)).toEqual(['AV210', 'AV9232'])
  })

  it('handles sold-out LifeMiles responses (`tripsList: null`) cleanly without throwing', async () => {
    const raw = JSON.parse(
      fs.readFileSync(path.join(FIXTURES_DIR, 'av-nrt-hkg-soldout-2026.json'), 'utf8')
    )
    const results = new Results(
      'AV',
      new Query({
        fromCity: 'NRT',
        toCity: 'HKG',
        departDate: '2027-01-20',
        quantity: 2,
        partners: true
      }),
      null
    )
    await results.saveJSON('results', raw)
    expect(results.ok).toBe(true)
    expect(results.flights).toEqual([])
  })

  it('auto-expands virtual metros (TYO/NYC) to individual airports for AV because supportedMetros is empty', () => {
    const tyo = resolveLiveTargetsForEngine(['TYO'], avConfig.supportedMetros)
    expect(tyo.liveTargets).toEqual(['HND', 'NRT'])
    expect(tyo.compressedMetros).toEqual([])
    expect(tyo.expandedMetros).toEqual(['TYO'])

    const nyc = resolveLiveTargetsForEngine(['NYC'], avConfig.supportedMetros)
    expect(nyc.liveTargets).toEqual(['JFK', 'EWR', 'LGA'])
    expect(nyc.compressedMetros).toEqual([])
    expect(nyc.expandedMetros).toEqual(['NYC'])
  })

  it('supports E2E offline import into SQLite and passes fixture PII/token sanitizer checks', async () => {
    const fixturePath = path.join(FIXTURES_DIR, 'av-bog-jfk-2pax-2026.json')
    expect(scanFixtureBuffer(fs.readFileSync(fixturePath), fixturePath)).toEqual([])

    const dir = makeTempDir()
    const db = new FlightplanDb(':memory:')
    dbs.push(db)

    const imported = await importOfflineCapture(db, {
      engine: 'AV',
      fromCity: 'BOG',
      toCity: 'JFK',
      departDate: '2027-01-20',
      quantity: 2,
      partners: true,
      inputPath: fixturePath,
      dataDir: dir
    })

    expect(imported.skippedDuplicate).toBe(false)
    expect(imported.awardsSaved).toBeGreaterThanOrEqual(2)

    const page = db.searchAwardsPage({
      fromCity: 'BOG',
      toCity: 'JFK',
      startDate: '2027-01-20',
      endDate: '2027-01-20',
      direction: 'oneway',
      quantity: 2,
      engines: ['AV']
    })
    expect(page.total).toBe(2)
    expect(page.items.some((a) => a.segments[0]?.flight === 'AV210')).toBe(true)
    expect(page.items.some((a) => a.segments[0]?.flight === 'AV9232')).toBe(true)
  })
})
