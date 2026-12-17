import { describe, expect, it } from 'vitest'

import { buildCalendarMonths } from '../src/lib/calendar'
import type { FilteredAward } from '../src/types'

function makeAward(partial: Partial<FilteredAward> & { id: number; date: string; engine: string }): FilteredAward {
  return {
    requestId: 1,
    partner: 0,
    fromCity: 'HKG',
    toCity: 'HND',
    cabin: 'business',
    mixed: 0,
    duration: 245,
    stops: 0,
    quantity: 1,
    mileage: 35000,
    fees: '100 USD',
    fares: 'CS+',
    updatedAt: '2027-01-01',
    segments: [],
    leg: 'outbound',
    parsedFares: [
      {
        raw: 'CS+',
        code: 'CS',
        waitlisted: false,
        saver: true,
        name: 'Business',
        cabin: 'business'
      }
    ],
    ...partial
  }
}

describe('buildCalendarMonths', () => {
  it('builds months with accurate weekday offsets and multi-airline summaries on same date', () => {
    const awards: FilteredAward[] = [
      makeAward({
        id: 1,
        date: '2027-01-14',
        engine: 'NH',
        cabin: 'first',
        parsedFares: [
          { raw: 'FS+', code: 'FS', waitlisted: false, saver: true, name: 'First', cabin: 'first' }
        ]
      }),
      makeAward({
        id: 2,
        date: '2027-01-14',
        engine: 'CX',
        cabin: 'business',
        parsedFares: [
          { raw: 'CS+', code: 'CS', waitlisted: false, saver: true, name: 'Business', cabin: 'business' }
        ]
      }),
      makeAward({
        id: 3,
        date: '2027-02-04',
        engine: 'NH',
        cabin: 'business',
        parsedFares: [
          { raw: 'CS@', code: 'CS', waitlisted: true, saver: true, name: 'Business', cabin: 'business' }
        ]
      })
    ]

    const months = buildCalendarMonths('2027-01-01', '2027-03-31', awards, '2027-01-01')
    expect(months).toHaveLength(3)
    expect(months[0].label).toBe('January 2027')
    // Jan 1, 2027 is Friday (5)
    expect(months[0].startDay).toBe(5)
    expect(months[0].days).toHaveLength(31)
    expect(months[0].days[0].isToday).toBe(true)

    const jan14 = months[0].days[13]
    expect(jan14.date).toBe('2027-01-14')
    expect(jan14.awards).toHaveLength(2)
    expect(jan14.summaries.map((s) => s.engine)).toEqual(['CX', 'NH'])

    const feb4 = months[1].days[3]
    expect(feb4.summaries[0].waitlistedCount).toBe(1)
    expect(feb4.summaries[0].confirmedCount).toBe(0)
  })

  it('clamps month count to 13 months max', () => {
    const months = buildCalendarMonths('2027-01-01', '2029-12-31', [])
    expect(months).toHaveLength(13)
  })
})
