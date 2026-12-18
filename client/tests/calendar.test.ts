import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { MultiMonthGrid } from '../src/components/MultiMonthGrid'
import { buildCalendarWindow, computeNextFocusedDate } from '../src/lib/calendar'
import type { AppConfig, CalendarResponse } from '../src/types'

const sampleCalendar: CalendarResponse = {
  range: { startDate: '2027-01-01', endDate: '2027-03-31' },
  totalMatchingAwards: 4,
  totalMatchingOffers: 5,
  operatingAirlines: [],
  days: {
    '2027-01-14': {
      date: '2027-01-14',
      awardCount: 3,
      offerCount: 4,
      summaries: [
        {
          engine: 'CX',
          cabins: ['business'],
          longestCabins: ['business'],
          hasMixedCabinMismatch: false,
          confirmedCount: 1,
          waitlistedCount: 0,
          hasOutbound: true,
          hasInbound: false,
          confirmedPairCount: 0,
          latestCapturedAt: '2027-01-01T10:00:00Z',
          hasStaleWarning: false,
          hasRefreshFailureWarning: false
        },
        {
          engine: 'NH',
          cabins: ['first'],
          longestCabins: ['first'],
          hasMixedCabinMismatch: false,
          confirmedCount: 1,
          waitlistedCount: 0,
          hasOutbound: true,
          hasInbound: false,
          confirmedPairCount: 0,
          latestCapturedAt: '2027-01-01T10:00:00Z',
          hasStaleWarning: false,
          hasRefreshFailureWarning: false
        },
        {
          engine: 'SQ',
          cabins: ['business'],
          longestCabins: ['economy'],
          hasMixedCabinMismatch: true,
          confirmedCount: 1,
          waitlistedCount: 0,
          hasOutbound: true,
          hasInbound: false,
          confirmedPairCount: 0,
          latestCapturedAt: '2027-01-01T10:00:00Z',
          hasStaleWarning: false,
          hasRefreshFailureWarning: false
        }
      ]
    }
  },
  coverage: {
    '2027-01-10': [
      {
        date: '2027-01-10',
        engine: 'NH',
        direction: 'outbound',
        state: 'checked-empty',
        capturedAt: '2027-01-01T10:00:00Z',
        lastAttemptAt: '2027-01-01T10:00:00Z',
        lastAttemptStatus: 'success',
        lastAttemptError: null,
        offerCount: 0
      }
    ],
    '2027-01-12': [
      {
        date: '2027-01-12',
        engine: 'NH',
        direction: 'outbound',
        state: 'failed',
        capturedAt: null,
        lastAttemptAt: '2027-01-01T10:00:00Z',
        lastAttemptStatus: 'failed',
        lastAttemptError: 'Timeout',
        offerCount: 0
      }
    ]
  }
}

const mockConfig: AppConfig = {
  engines: [
    { id: 'NH', name: 'ANA Mileage Club', website: 'https://www.ana.co.jp', accent: 'emerald', fares: [] },
    { id: 'CX', name: 'Cathay', website: 'https://www.cathaypacific.com', accent: 'blue', fares: [] },
    { id: 'SQ', name: 'Singapore Airlines', website: 'https://www.singaporeair.com', accent: 'violet', fares: [] }
  ],
  aircraft: [],
  airlines: [],
  cabins: []
}

describe('buildCalendarWindow & MultiMonthGrid', () => {
  it('builds calendar window with coverage gaps and spoken ARIA summaries', () => {
    const win = buildCalendarWindow('2027-01-01', '2027-03-31', sampleCalendar, '2027-01-01')
    expect(win.months).toHaveLength(3)
    expect(win.isWindowCapped).toBe(false)

    const jan10 = win.months[0].days[9]
    expect(jan10.coverageState).toBe('checked-empty')
    expect(jan10.ariaLabel).toContain('checked, no matching awards found')

    const jan11 = win.months[0].days[10]
    expect(jan11.coverageState).toBe('unchecked')
    expect(jan11.ariaLabel).toContain('unchecked')

    const jan12 = win.months[0].days[11]
    expect(jan12.coverageState).toBe('failed')
    expect(jan12.ariaLabel).toContain('search failed')

    const jan14 = win.months[0].days[13]
    expect(jan14.coverageState).toBe('available')
    expect(jan14.ariaLabel).toContain('outbound')
    expect(jan14.ariaLabel).toContain('3 itineraries')

    const html = renderToStaticMarkup(
      createElement(MultiMonthGrid, {
        window: win,
        config: mockConfig,
        selectedDate: null,
        pinnedOutbound: null,
        onSelectDate: () => {}
      })
    )
    expect(html).toContain('aria-label="Thursday, January 14, 2027')
    expect(html).toContain('+1 more')
  })

  it('caps window at 13 months and exposes nextWindowStartDate for month 14', () => {
    const win = buildCalendarWindow('2027-01-01', '2029-12-31', null)
    expect(win.months).toHaveLength(13)
    expect(win.totalMonthsInRange).toBe(36)
    expect(win.isWindowCapped).toBe(true)
    expect(win.nextWindowStartDate).toBe('2028-02-01')
  })

  it('supports keyboard navigation across days and months', () => {
    expect(
      computeNextFocusedDate('2027-01-31', 'ArrowRight', '2027-01-01', '2027-03-31')
    ).toBe('2027-02-01')
    expect(
      computeNextFocusedDate('2027-01-31', 'PageDown', '2027-01-01', '2027-03-31')
    ).toBe('2027-02-28')
    expect(
      computeNextFocusedDate('2027-02-01', 'ArrowLeft', '2027-01-01', '2027-03-31')
    ).toBe('2027-01-31')
    expect(
      computeNextFocusedDate('2027-01-15', 'ArrowDown', '2027-01-01', '2027-03-31')
    ).toBe('2027-01-22')
  })
})
