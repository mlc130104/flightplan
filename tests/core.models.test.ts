import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Award } from '../src/core/Award.js'
import { Flight } from '../src/core/Flight.js'
import { Query } from '../src/core/Query.js'
import { Results } from '../src/core/Results.js'
import { Segment } from '../src/core/Segment.js'
import { mockConfig } from '../src/engines/mock/index.js'
import '../src/engines/index.js'

describe('Core Domain Models', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-core-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates Query and computes diffs', () => {
    const q1 = new Query({
      fromCity: 'hkg',
      toCity: 'hnd',
      departDate: '2027-01-14',
      returnDate: '2027-01-21',
      cabin: 'business',
      quantity: 2,
      partners: true
    })

    expect(q1.fromCity).toBe('HKG')
    expect(q1.toCity).toBe('HND')
    expect(q1.oneWay).toBe(false)

    const q2 = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-15',
      returnDate: '2027-01-21',
      cabin: 'business',
      quantity: 2,
      partners: true
    })

    expect(q2.diff(q1)).toEqual({ departDate: '2027-01-15' })

    expect(() =>
      new Query({
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-02-01',
        returnDate: '2027-01-01'
      })
    ).toThrow(/Invalid query date range/)
  })

  it('computes timezone-aware Segment durations, dateline lagDays, overnight, and rejects negative durations', () => {
    // HKG (UTC+8) 14:25 -> HND (UTC+9) 19:30 = 4h05m = 245m
    const hkgHnd = new Segment({
      flight: 'NH860',
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-01-14',
      departure: '14:25',
      arrival: '19:30'
    })
    expect(hkgHnd.duration).toBe(245)
    expect(hkgHnd.overnight).toBe(false)

    // SFO (PST UTC-8 in Jan) 00:20 -> HND (JST UTC+9) 04:35 (+1d) = 11h15m = 675m
    const sfoHndDaytime = new Segment({
      flight: 'NH107',
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-01-20',
      departure: '00:20',
      arrival: '04:35',
      lagDays: 1
    })
    expect(sfoHndDaytime.duration).toBe(675)
    expect(sfoHndDaytime.overnight).toBe(false)

    // Red-eye: SFO 22:30 -> HND 02:45 (+2d) = 675m, crosses 1am in origin clock
    const sfoHndRedEye = new Segment({
      flight: 'NH109',
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-01-20',
      departure: '22:30',
      arrival: '02:45',
      lagDays: 2
    })
    expect(sfoHndRedEye.duration).toBe(675)
    expect(sfoHndRedEye.overnight).toBe(true)

    // Negative duration throws
    const invalid = new Segment({
      flight: 'NH107',
      fromCity: 'SFO',
      toCity: 'HND',
      date: '2027-01-20',
      departure: '14:00',
      arrival: '10:00',
      lagDays: 0
    })
    expect(() => invalid.duration).toThrow(/Invalid segment duration/)
  })

  it('links Flight segments, computes layovers, and dedupes flights across awards', () => {
    const seg1 = new Segment({
      flight: 'BR868',
      fromCity: 'HKG',
      toCity: 'TPE',
      date: '2027-02-04',
      departure: '13:40',
      arrival: '15:25',
      cabin: 'economy'
    })
    const seg2 = new Segment({
      flight: 'NH854',
      fromCity: 'TPE',
      toCity: 'HND',
      date: '2027-02-04',
      departure: '17:00',
      arrival: '21:30',
      cabin: 'business'
    })

    const f1 = new Flight([seg1, seg2])
    const a1 = new Award(
      {
        engine: 'MOCK',
        fare: 'CS',
        quantity: 2,
        mileageCost: 40000,
        fees: '135.00 USD'
      },
      f1,
      mockConfig
    )

    const f2 = new Flight([seg1, seg2])
    const a2 = new Award(
      {
        engine: 'MOCK',
        fare: 'C1',
        quantity: 1,
        mileageCost: 60000,
        fees: '135.00 USD'
      },
      f2,
      mockConfig
    )

    expect(f1.stops).toBe(1)
    expect(f1.minLayover).toBe(95)
    expect(f1.duration).toBe(410)
    expect(a1.mixedCabin).toBe(true)
    expect(a1.partner).toBe(true)

    const deduped = Flight.dedupe([a1.flight!, a2.flight!])
    expect(deduped).toHaveLength(1)
    expect(deduped[0].awards).toHaveLength(2)
    expect(deduped[0].awards.map((a) => a.fareToken())).toEqual(['CS+', 'C1+'])
  })

  it('saves and reloads gzipped JSON/HTML Results assets and parses via Cheerio', async () => {
    const dir = makeTempDir()
    const query = new Query({
      fromCity: 'HKG',
      toCity: 'HND',
      departDate: '2027-01-14',
      cabin: 'business',
      json: { path: path.join(dir, 'sample.json'), gzip: true },
      html: { path: path.join(dir, 'sample.html'), gzip: true }
    })

    const results = new Results('MOCK', query, null)
    await results.saveJSON('results', {
      flights: [
        {
          cabin: 'business',
          fare: 'CS',
          quantity: 2,
          mileageCost: 35000,
          fees: '120.00 USD',
          segments: [
            {
              flight: 'NH860',
              airline: 'NH',
              aircraft: '789',
              fromCity: 'HKG',
              toCity: 'HND',
              date: '2027-01-14',
              departure: '14:25',
              arrival: '19:30',
              cabin: 'business'
            }
          ]
        }
      ]
    })
    await results.saveHTML('default', '<div class="award"><h1>NH860</h1></div>')

    expect(fs.existsSync(path.join(dir, 'sample.json.gz'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'sample.html.gz'))).toBe(true)

    const serialized = results.trimContents().toJSON()
    const reloaded = Results.fromJSON(serialized)

    expect(reloaded.$('default')?.('h1').text()).toBe('NH860')
    expect(reloaded.awards).toHaveLength(1)
    expect(reloaded.awards[0].fareToken()).toBe('CS+')
    expect(reloaded.flights[0].duration).toBe(245)
  })
})
