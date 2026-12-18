import { describe, expect, it } from 'vitest'

import { getEngineTheme } from '../src/lib/engineTheme'
import { extractOperatingAirlines, filterAwards, parseFareTokens } from '../src/lib/filters'
import {
  computeDefaultDateRange,
  deriveRouteDateRange,
  sanitizePersistedFilters
} from '../src/lib/settings'
import type { AppConfig, AwardWithSegments, DbStats, SearchFilters } from '../src/types'

const mockConfig: AppConfig = {
  engines: [
    {
      id: 'NH',
      name: 'ANA Mileage Club',
      website: 'https://www.ana.co.jp',
      accent: 'emerald',
      fares: [
        { code: 'FS', cabin: 'first', saver: true, name: 'First' },
        { code: 'CS', cabin: 'business', saver: true, name: 'Business' }
      ]
    },
    {
      id: 'CX',
      name: 'Cathay',
      website: 'https://www.cathaypacific.com',
      accent: 'blue',
      fares: [
        { code: 'CS', cabin: 'business', saver: true, name: 'Business Standard' },
        { code: 'C1', cabin: 'business', saver: false, name: 'Business Choice' }
      ]
    }
  ],
  airlines: [
    { iata: 'NH', icao: 'ANA', name: 'All Nippon Airways' },
    { iata: 'CX', icao: 'CPA', name: 'Cathay Pacific' },
    { iata: 'BR', icao: 'EVA', name: 'EVA Air' }
  ],
  aircraft: [],
  cabins: []
}

const baseFilters: SearchFilters = {
  fromCity: 'HKG',
  toCity: 'HND',
  startDate: '2027-01-01',
  endDate: '2027-03-31',
  direction: 'roundtrip',
  quantity: 1,
  cabins: ['first', 'business', 'premium', 'economy'],
  selectedEngines: [],
  selectedAirlines: [],
  maxStops: -1,
  showPartner: true,
  showWaitlisted: true,
  showNonSaver: true,
  showMixedCabin: true
}

const sampleAwards: AwardWithSegments[] = [
  {
    id: 1,
    requestId: 1,
    engine: 'NH',
    partner: 0,
    fromCity: 'HKG',
    toCity: 'HND',
    date: '2027-01-09',
    cabin: 'business',
    longestCabin: 'business',
    mixed: 0,
    duration: 245,
    stops: 0,
    quantity: 1,
    mileage: 35000,
    fees: '124.50 USD',
    fares: 'CS@',
    itineraryKey: null,
    legDirection: 'outbound',
    capturedAt: '2027-01-01',
    updatedAt: '2027-01-01',
    offers: [],
    segments: [
      {
        id: 1,
        awardId: 1,
        position: 0,
        airline: 'NH',
        flight: 'NH860',
        aircraft: '789',
        fromCity: 'HKG',
        toCity: 'HND',
        date: '2027-01-09',
        departure: '14:25',
        arrival: '19:30',
        duration: 245,
        nextConnection: null,
        cabin: 'business',
        stops: 0,
        lagDays: 0,
        bookingCode: 'I',
        updatedAt: '2027-01-01'
      }
    ]
  },
  {
    id: 2,
    requestId: 2,
    engine: 'CX',
    partner: 0,
    fromCity: 'HND',
    toCity: 'HKG',
    date: '2027-01-21',
    cabin: 'business',
    longestCabin: 'business',
    mixed: 0,
    duration: 300,
    stops: 0,
    quantity: 2,
    mileage: 32000,
    fees: '102.00 USD',
    fares: 'CS+ C1+',
    itineraryKey: null,
    legDirection: 'inbound',
    capturedAt: '2027-01-01',
    updatedAt: '2027-01-01',
    offers: [],
    segments: [
      {
        id: 2,
        awardId: 2,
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
        nextConnection: null,
        cabin: 'business',
        stops: 0,
        lagDays: 0,
        bookingCode: 'U',
        updatedAt: '2027-01-01'
      }
    ]
  },
  {
    id: 3,
    requestId: 1,
    engine: 'NH',
    partner: 1,
    fromCity: 'HKG',
    toCity: 'HND',
    date: '2027-02-04',
    cabin: 'business',
    longestCabin: 'economy',
    mixed: 1,
    duration: 410,
    stops: 1,
    quantity: 2,
    mileage: 40000,
    fees: '135.00 USD',
    fares: 'CS+',
    itineraryKey: null,
    legDirection: 'outbound',
    capturedAt: '2027-01-01',
    updatedAt: '2027-01-01',
    offers: [],
    segments: [
      {
        id: 3,
        awardId: 3,
        position: 0,
        airline: 'BR',
        flight: 'BR868',
        aircraft: '333',
        fromCity: 'HKG',
        toCity: 'TPE',
        date: '2027-02-04',
        departure: '13:40',
        arrival: '15:25',
        duration: 105,
        nextConnection: 95,
        cabin: 'economy',
        stops: 0,
        lagDays: 0,
        bookingCode: 'X',
        updatedAt: '2027-01-01'
      },
      {
        id: 4,
        awardId: 3,
        position: 1,
        airline: 'NH',
        flight: 'NH854',
        aircraft: '788',
        fromCity: 'TPE',
        toCity: 'HND',
        date: '2027-02-04',
        departure: '17:00',
        arrival: '21:30',
        duration: 210,
        nextConnection: null,
        cabin: 'business',
        stops: 0,
        lagDays: 0,
        bookingCode: 'I',
        updatedAt: '2027-01-01'
      }
    ]
  }
]

describe('parseFareTokens', () => {
  it('parses open and waitlisted tokens', () => {
    expect(parseFareTokens('FS+ CS@ C1+')).toEqual([
      { raw: 'FS+', code: 'FS', waitlisted: false },
      { raw: 'CS@', code: 'CS', waitlisted: true },
      { raw: 'C1+', code: 'C1', waitlisted: false }
    ])
  })
})

describe('filterAwards', () => {
  it('tags outbound vs inbound legs and strips non-saver tokens when disabled', () => {
    const out = filterAwards(
      sampleAwards,
      { ...baseFilters, showNonSaver: false },
      mockConfig
    )
    expect(out).toHaveLength(3)
    expect(out[0].leg).toBe('outbound')
    expect(out[1].leg).toBe('inbound')
    expect(out[1].parsedFares.map((f) => f.raw)).toEqual(['CS+'])
  })

  it('filters out waitlisted, partner, mixed-cabin, and multi-stop awards', () => {
    const noWaitlist = filterAwards(
      sampleAwards,
      { ...baseFilters, showWaitlisted: false },
      mockConfig
    )
    expect(noWaitlist.map((a) => a.id)).toEqual([2, 3])

    const nonstopOnly = filterAwards(
      sampleAwards,
      { ...baseFilters, maxStops: 0, showPartner: false, showMixedCabin: false },
      mockConfig
    )
    expect(nonstopOnly.map((a) => a.id)).toEqual([1, 2])
  })

  it('filters by selected engine and operating airline', () => {
    const cxOnly = filterAwards(
      sampleAwards,
      { ...baseFilters, selectedEngines: ['CX'] },
      mockConfig
    )
    expect(cxOnly.map((a) => a.id)).toEqual([2])

    const nhOnlyOperating = filterAwards(
      sampleAwards,
      { ...baseFilters, selectedAirlines: ['NH'] },
      mockConfig
    )
    expect(nhOnlyOperating.map((a) => a.id)).toEqual([1])
  })
})

describe('extractOperatingAirlines', () => {
  it('lists unique sorted operating airlines', () => {
    expect(extractOperatingAirlines(sampleAwards, mockConfig.airlines)).toEqual([
      { code: 'NH', name: 'All Nippon Airways' },
      { code: 'CX', name: 'Cathay Pacific' },
      { code: 'BR', name: 'EVA Air' }
    ])
  })
})

describe('Settings, Dynamic Defaults & Registry Theme (Review 09)', () => {
  it('computes dynamic default range from current month instead of hardcoded 2027 dates', () => {
    expect(computeDefaultDateRange('2026-12-19')).toEqual({
      startDate: '2026-12-01',
      endDate: '2027-02-28'
    })
  })

  it('derives route date range from stats coverage and validates persisted engines', () => {
    const stats: DbStats = {
      totalRequests: 2,
      totalAwards: 4,
      totalOffers: 4,
      routes: [
        {
          engine: 'NH',
          fromCity: 'SFO',
          toCity: 'HND',
          awardCount: 2,
          offerCount: 2,
          checkedDatesCount: 2,
          minDate: '2026-11-10',
          maxDate: '2026-11-28',
          lastCapturedAt: null,
          lastUpdated: '2026-11-01'
        }
      ]
    }
    expect(deriveRouteDateRange(stats, 'SFO', 'HND', '2026-12-19')).toEqual({
      startDate: '2026-11-10',
      endDate: '2026-11-28'
    })
    expect(deriveRouteDateRange(stats, 'LAX', 'NRT', '2026-12-19')).toEqual({
      startDate: '2026-12-01',
      endDate: '2027-02-28'
    })

    const sanitized = sanitizePersistedFilters(
      { selectedEngines: ['NH', 'REMOVED_ENGINE'] },
      mockConfig,
      '2026-12-19'
    )
    expect(sanitized.selectedEngines).toEqual(['NH'])
  })

  it('returns registry-driven theme with deterministic readable fallback for unknown engines', () => {
    expect(getEngineTheme('NH', mockConfig.engines).swatch).toBe('bg-emerald-500')
    expect(getEngineTheme('UNKNOWN_CARRIER', mockConfig.engines).pill).toContain('border-')
  })
})
