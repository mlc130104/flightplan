import { describe, expect, it } from 'vitest'

import { planSearchDates } from '../src/cli/dateRules.js'
import { EngineConfig } from '../src/core/Config.js'
import { CABINS } from '../src/core/consts.js'
import { FlightplanDb } from '../src/db/repository.js'

const testConfig = new EngineConfig({
  id: 'NH',
  name: 'ANA',
  homeURL: 'https://www.ana.co.jp',
  searchURL: 'https://www.ana.co.jp',
  validation: { minDays: 1, maxDays: 355 },
  tripMinDays: 2,
  fares: [{ code: 'CS', cabin: CABINS.business, saver: true, name: 'Business' }]
})

describe('CLI Roundtrip Date Rules & TTL', () => {
  it('requires exactly one return rule and rejects conflicting flags', () => {
    // Missing return rule on roundtrip
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: false,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exactly one return rule/)

    // Conflicting returnDate and tripDays
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: false,
        returnDate: '2027-01-15',
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exactly one return rule/)

    // Conflicting oneway + tripDays
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-01-10',
        oneway: true,
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/Conflicting options/)
  })

  it('handles month-end, leap day, and rejects returns exceeding booking window', () => {
    // Month-end: Jan 31 + 2d -> Feb 2
    const monthEnd = planSearchDates({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2027-01-31',
      endDate: '2027-02-01',
      oneway: false,
      tripDays: 2,
      config: testConfig,
      todayIso: '2027-01-01'
    })
    expect(monthEnd).toEqual([
      { departDate: '2027-01-31', returnDate: '2027-02-02' },
      { departDate: '2027-02-01', returnDate: '2027-02-03' }
    ])

    // Leap day: 2028-02-28 + 2d -> 2028-03-01 (and 2028-02-29 + 2d -> 2028-03-02)
    const leap = planSearchDates({
      fromCity: 'HKG',
      toCity: 'HND',
      startDate: '2028-02-28',
      endDate: '2028-02-29',
      oneway: false,
      tripDays: 2,
      config: testConfig,
      todayIso: '2028-01-01'
    })
    expect(leap).toEqual([
      { departDate: '2028-02-28', returnDate: '2028-03-01' },
      { departDate: '2028-02-29', returnDate: '2028-03-02' }
    ])

    // Final outbound whose return exceeds maxDays (355) is rejected
    expect(() =>
      planSearchDates({
        fromCity: 'HKG',
        toCity: 'HND',
        startDate: '2027-12-20',
        oneway: false,
        tripDays: 5,
        config: testConfig,
        todayIso: '2027-01-01'
      })
    ).toThrow(/exceeds NH booking window/)
  })

  it('respects fresh empty observations within TTL and re-searches expired positive observations', () => {
    const db = new FlightplanDb(':memory:')
    try {
      const now = '2027-01-10T12:00:00.000Z'
      const freshEmptyTime = '2027-01-10T06:00:00.000Z' // 6h ago (< 24h TTL)
      const expiredTime = '2027-01-08T00:00:00.000Z' // 60h ago (> 24h TTL)

      db.insertRequest({
        engine: 'NH',
        accountScope: 'default',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-02-01',
        returnDate: null,
        cabin: 'business',
        quantity: 1,
        assets: '{}',
        status: 'success',
        offerCount: 0,
        capturedAt: freshEmptyTime
      })

      db.insertRequest({
        engine: 'NH',
        accountScope: 'default',
        partners: false,
        fromCity: 'HKG',
        toCity: 'HND',
        departDate: '2027-02-02',
        returnDate: null,
        cabin: 'business',
        quantity: 1,
        assets: '{}',
        status: 'success',
        offerCount: 2,
        capturedAt: expiredTime
      })

      const freshSkip = db.findFreshSuccessfulRequest(
        {
          engine: 'NH',
          accountScope: 'default',
          partners: false,
          fromCity: 'HKG',
          toCity: 'HND',
          departDate: '2027-02-01',
          returnDate: null,
          cabin: 'business',
          quantity: 1
        },
        24,
        now
      )
      expect(freshSkip).toBeDefined()

      const expiredHit = db.findFreshSuccessfulRequest(
        {
          engine: 'NH',
          accountScope: 'default',
          partners: false,
          fromCity: 'HKG',
          toCity: 'HND',
          departDate: '2027-02-02',
          returnDate: null,
          cabin: 'business',
          quantity: 1
        },
        24,
        now
      )
      expect(expiredHit).toBeUndefined()
    } finally {
      db.close()
    }
  })
})
