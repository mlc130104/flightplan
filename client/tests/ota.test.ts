import { describe, expect, it } from 'vitest'

import {
  applyScanRangePreset,
  buildAdjacentStepDates,
  buildExternalBookingLink,
  buildOfferPinKey,
  buildScratchpadUpsertPayload,
  CABIN_DISPLAY_ORDER,
  clampScanRange,
  diffDaysIso,
  formatDurationMinutes,
  formatRelativeFreshness,
  formatScratchpadMarkdown,
  groupAwardsByPhysicalFlight,
  MAX_SCAN_RANGE_DAYS,
  moveProgramInOrder,
  orderByProgramPreference,
  selectRepresentativeOfferForCabin,
  shiftScanRange,
  sortAwardsForOta,
  updateScanRangeEnd,
  updateScanRangeStart
} from '../src/lib/ota'
import type { AwardWithSegments, OfferRow, ScratchpadItemWithSync } from '../src/types'

function makeOffer(partial: Partial<OfferRow> & Pick<OfferRow, 'id' | 'cabin' | 'status'>): OfferRow {
  return {
    awardId: 1,
    requestId: 1,
    engine: 'CX',
    legDirection: 'outbound',
    fareCode: 'CS',
    fareName: 'Business Standard',
    saver: 1,
    segmentCabins: [partial.cabin],
    longestCabin: partial.cabin,
    mixed: 0,
    requestedPassengers: 1,
    seatsKnown: 2,
    seatsExact: 1,
    mileage: 33000,
    cashAmount: 682,
    cashCurrency: 'HKD',
    fees: '682 HKD',
    pricingBasis: 'per_passenger',
    isConfirmedPair: 0,
    updatedAt: '2027-01-01T00:00:00Z',
    ...partial
  }
}

function makeAward(partial: Partial<AwardWithSegments> & Pick<AwardWithSegments, 'id' | 'engine'>): AwardWithSegments {
  return {
    requestId: 1,
    partner: 0,
    fromCity: 'HKG',
    toCity: 'NRT',
    date: '2027-05-04',
    cabin: 'business',
    longestCabin: 'business',
    mixed: 0,
    duration: 260,
    stops: 0,
    quantity: 2,
    mileage: 33000,
    fees: '682 HKD',
    fares: 'CS+',
    itineraryKey: null,
    legDirection: 'outbound',
    capturedAt: '2027-05-01T00:00:00Z',
    updatedAt: '2027-05-01T00:00:00Z',
    segments: [
      {
        id: 1,
        awardId: partial.id,
        position: 0,
        airline: partial.engine,
        flight: `${partial.engine}504`,
        aircraft: '359',
        fromCity: 'HKG',
        toCity: 'NRT',
        date: '2027-05-04',
        departure: '09:05',
        arrival: '14:25',
        duration: 260,
        nextConnection: null,
        cabin: 'business',
        stops: 0,
        lagDays: 0,
        bookingCode: 'U',
        updatedAt: '2027-05-01T00:00:00Z'
      }
    ],
    offers: [makeOffer({ id: 1, cabin: 'business', status: 'open', mileage: 33000 })],
    ...partial
  }
}

describe('OTA Helpers (Milestone 7C)', () => {
  it('builds pre-filled CX IBEFacade deep-link and external NH landing link without touching managed Chrome', () => {
    const cxAward = makeAward({ id: 10, engine: 'CX', fromCity: 'HKG', toCity: 'NRT', date: '2027-05-04' })
    const cxLink = buildExternalBookingLink(cxAward, 'business', 2)
    expect(cxLink.label).toBe('Book on Cathay')
    const url = new URL(cxLink.url)
    expect(url.origin + url.pathname).toBe('https://api.cathaypacific.com/redibe/IBEFacade')
    expect(url.searchParams.get('TRIPTYPE')).toBe('O')
    expect(url.searchParams.get('CABINCLASS')).toBe('C')
    expect(url.searchParams.get('ADULT')).toBe('2')
    expect(url.searchParams.get('ORIGIN[1]')).toBe('HKG')
    expect(url.searchParams.get('DESTINATION[1]')).toBe('NRT')
    expect(url.searchParams.get('DEPARTUREDATE[1]')).toBe('20270504')

    const nhAward = makeAward({ id: 11, engine: 'NH' })
    const nhLink = buildExternalBookingLink(nhAward, 'business', 1)
    expect(nhLink.label).toBe('Book on ANA')
    expect(nhLink.url).toContain('ana.co.jp')

    const asAward = makeAward({ id: 12, engine: 'AS', fromCity: 'HKG', toCity: 'NRT', date: '2027-05-04' })
    const asLink = buildExternalBookingLink(asAward, 'economy', 3)
    expect(asLink.label).toBe('Book on Alaska')
    const asUrl = new URL(asLink.url)
    expect(asUrl.origin + asUrl.pathname).toBe('https://www.alaskaair.com/search/results')
    expect(asUrl.searchParams.get('O')).toBe('HKG')
    expect(asUrl.searchParams.get('D')).toBe('NRT')
    expect(asUrl.searchParams.get('OD')).toBe('2027-05-04')
    expect(asUrl.searchParams.get('A')).toBe('3')
    expect(asUrl.searchParams.get('ShoppingMethod')).toBe('onlineaward')
    expect(asUrl.searchParams.get('locale')).toBe('en-us')
  })

  it('orders cabins lowest-first and groups overlapping Oneworld flights without cross-program inventory leakage', () => {
    expect(CABIN_DISPLAY_ORDER).toEqual(['economy', 'premium', 'business', 'first'])

    // Same physical flight CX 520 (HKG -> NRT): CX has Economy + Business (4+ avail, exact=0); AS has Economy only (3 seats, exact=1)
    const cx520OnCx = makeAward({
      id: 101,
      engine: 'CX',
      partner: 0,
      fromCity: 'HKG',
      toCity: 'NRT',
      date: '2027-05-04',
      segments: [
        {
          id: 101,
          awardId: 101,
          position: 0,
          airline: 'CX',
          flight: 'CX 0520',
          aircraft: '351',
          fromCity: 'HKG',
          toCity: 'NRT',
          date: '2027-05-04',
          departure: '10:30',
          arrival: '16:05',
          duration: 275,
          nextConnection: null,
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'U',
          updatedAt: '2027-05-01T00:00:00Z'
        }
      ],
      offers: [
        makeOffer({
          id: 201,
          engine: 'CX',
          cabin: 'economy',
          status: 'open',
          mileage: 12500,
          fees: '485 HKD',
          seatsKnown: 4,
          seatsExact: 0
        }),
        makeOffer({
          id: 202,
          engine: 'CX',
          cabin: 'business',
          status: 'open',
          mileage: 32000,
          fees: '485 HKD',
          seatsKnown: 4,
          seatsExact: 0
        })
      ]
    })

    const cx520OnAs = makeAward({
      id: 102,
      engine: 'AS',
      partner: 1,
      fromCity: 'HKG',
      toCity: 'NRT',
      date: '2027-05-04',
      segments: [
        {
          id: 102,
          awardId: 102,
          position: 0,
          airline: 'CX',
          flight: 'CX520',
          aircraft: '351',
          fromCity: 'HKG',
          toCity: 'NRT',
          date: '2027-05-04',
          departure: '10:30',
          arrival: '16:05',
          duration: 275,
          nextConnection: null,
          cabin: 'economy',
          stops: 0,
          lagDays: 0,
          bookingCode: 'X',
          updatedAt: '2027-05-01T00:00:00Z'
        }
      ],
      offers: [
        makeOffer({
          id: 203,
          engine: 'AS',
          cabin: 'economy',
          status: 'open',
          mileage: 7500,
          fees: '46.20 USD',
          seatsKnown: 3,
          seatsExact: 1
        })
      ]
    })

    const groups = groupAwardsByPhysicalFlight([cx520OnCx, cx520OnAs], 'recommended', 'economy')
    expect(groups).toHaveLength(1)
    expect(groups[0].cabinsPresent).toEqual(['economy', 'business'])
    // AS ranks first for Economy (7,500 < 12,500), followed by CX
    expect(groups[0].programAwards.map((p) => p.engine)).toEqual(['AS', 'CX'])

    // Strict per-program inventory isolation: AS has 0 Business offers (never inherits CX's Business seats), and CX retains its own seatsExact=0 (never inherits AS's seatsExact=1)
    const asRow = groups[0].programAwards.find((p) => p.engine === 'AS')!
    const cxRow = groups[0].programAwards.find((p) => p.engine === 'CX')!
    expect(selectRepresentativeOfferForCabin(asRow.offers, 'business')).toBeNull()
    expect(selectRepresentativeOfferForCabin(asRow.offers, 'economy')?.seatsKnown).toBe(3)
    expect(selectRepresentativeOfferForCabin(asRow.offers, 'economy')?.seatsExact).toBe(1)
    expect(selectRepresentativeOfferForCabin(cxRow.offers, 'economy')?.seatsKnown).toBe(4)
    expect(selectRepresentativeOfferForCabin(cxRow.offers, 'economy')?.seatsExact).toBe(0)
    expect(selectRepresentativeOfferForCabin(cxRow.offers, 'business')?.mileage).toBe(32000)
  })

  it('builds deterministic Scratchpad pin keys and formats native-currency wallet totals in Markdown', () => {
    const asAward = makeAward({
      id: 301,
      engine: 'AS',
      fromCity: 'HKG',
      toCity: 'HND',
      date: '2027-05-03'
    })
    const offer = makeOffer({
      id: 401,
      engine: 'AS',
      cabin: 'business',
      status: 'open',
      mileage: 15000,
      fees: '46.20 USD',
      cashAmount: 46.2,
      cashCurrency: 'USD',
      seatsKnown: 2,
      seatsExact: 1
    })

    expect(buildOfferPinKey(asAward, 'business')).toBe('2027-05-04:HKG-NRT:AS504|AS|business')
    const upsert = buildScratchpadUpsertPayload({
      award: asAward,
      cabin: 'business',
      offer,
      carrierLabel: 'Japan Airlines',
      aircraftLabel: 'Boeing 787-8',
      flightDesignators: 'JL26'
    })
    expect(upsert.engine).toBe('AS')
    expect(upsert.snapshotMileage).toBe(15000)

    const items: ScratchpadItemWithSync[] = [
      {
        id: 1,
        pinKey: 'k1',
        role: 'primary',
        engine: 'AS',
        cabin: 'business',
        flightDate: '2027-05-03',
        fromCity: 'HKG',
        toCity: 'HND',
        departure: '15:15',
        arrival: '20:25',
        duration: 250,
        stops: 0,
        totalLagDays: 0,
        flightDesignators: 'JL26',
        carrierLabel: 'Japan Airlines',
        aircraftLabel: 'Boeing 787-8',
        physicalFlightKey: '2027-05-03:HKG-HND:JL26',
        snapshotMileage: 15000,
        snapshotFees: '46.20 USD',
        snapshotCashAmount: 46.2,
        snapshotCashCurrency: 'USD',
        snapshotSeatsKnown: 2,
        snapshotSeatsExact: 1,
        snapshotStatus: 'open',
        snapshotMixed: 0,
        snapshotLongestCabin: 'business',
        pinnedCapturedAt: '2027-05-01T00:00:00Z',
        createdAt: '2027-05-01T00:00:00Z',
        updatedAt: '2027-05-01T00:00:00Z',
        syncState: 'confirmed',
        latestMileage: 15000,
        latestFees: '46.20 USD',
        latestCashAmount: 46.2,
        latestCashCurrency: 'USD',
        latestSeatsKnown: 2,
        latestSeatsExact: 1,
        latestStatus: 'open',
        latestCapturedAt: '2027-05-01T01:00:00Z'
      },
      {
        id: 2,
        pinKey: 'k2',
        role: 'backup',
        engine: 'CX',
        cabin: 'business',
        flightDate: '2027-05-04',
        fromCity: 'HKG',
        toCity: 'NRT',
        departure: '10:30',
        arrival: '16:05',
        duration: 275,
        stops: 0,
        totalLagDays: 0,
        flightDesignators: 'CX520',
        carrierLabel: 'Cathay Pacific',
        aircraftLabel: 'Airbus A350-1000',
        physicalFlightKey: '2027-05-04:HKG-NRT:CX520',
        snapshotMileage: 32000,
        snapshotFees: '485 HKD',
        snapshotCashAmount: 485,
        snapshotCashCurrency: 'HKD',
        snapshotSeatsKnown: 4,
        snapshotSeatsExact: 0,
        snapshotStatus: 'open',
        snapshotMixed: 0,
        snapshotLongestCabin: 'business',
        pinnedCapturedAt: '2027-05-01T00:00:00Z',
        createdAt: '2027-05-01T00:00:00Z',
        updatedAt: '2027-05-01T00:00:00Z',
        syncState: 'gone',
        latestMileage: null,
        latestFees: null,
        latestCashAmount: null,
        latestCashCurrency: null,
        latestSeatsKnown: 0,
        latestSeatsExact: 1,
        latestStatus: null,
        latestCapturedAt: '2027-05-01T02:00:00Z'
      }
    ]

    const md = formatScratchpadMarkdown(items, 2)
    // Primary AS leg scaled for 2 pax = 30,000 pts + 92.40 USD; Backup CX leg excluded from Required Points total and flagged GONE
    expect(md).toContain('**AS** (1 leg): **30,000 pts** + 92.40 USD')
    expect(md).not.toContain('**CX** (1 leg):')
    expect(md).toContain('⚠️ GONE ON LAST CHECK')
  })

  it('builds sequential adjacent step dates skipping already-checked dates first', () => {
    const checked = new Set(['2027-05-04'])
    expect(buildAdjacentStepDates('2027-05-04', 1, checked)).toEqual([
      '2027-05-03',
      '2027-05-05'
    ])

    const allChecked = new Set(['2027-05-03', '2027-05-04', '2027-05-05'])
    expect(buildAdjacentStepDates('2027-05-04', 1, allChecked)).toEqual([
      '2027-05-03',
      '2027-05-04',
      '2027-05-05'
    ])
  })

  it('prioritizes open offers over waitlisted offers and sorts program cards accurately', () => {
    const rep = selectRepresentativeOfferForCabin(
      [
        makeOffer({ id: 1, cabin: 'business', status: 'waitlisted', mileage: 24000 }),
        makeOffer({ id: 2, cabin: 'business', status: 'open', mileage: 33000 })
      ],
      'business'
    )
    expect(rep?.id).toBe(2)

    const slowOneStop = makeAward({
      id: 1,
      engine: 'CX',
      stops: 1,
      duration: 410,
      offers: [makeOffer({ id: 11, cabin: 'business', status: 'open', mileage: 33000 })],
      segments: [
        {
          id: 1,
          awardId: 1,
          position: 0,
          airline: 'CX',
          flight: 'CX564',
          aircraft: '333',
          fromCity: 'HKG',
          toCity: 'TPE',
          date: '2027-05-04',
          departure: '08:10',
          arrival: '10:05',
          duration: 115,
          nextConnection: 85,
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'U',
          updatedAt: '2027-05-01T00:00:00Z'
        }
      ]
    })

    const fastNonstopCheaper = makeAward({
      id: 2,
      engine: 'NH',
      stops: 0,
      duration: 245,
      offers: [
        makeOffer({
          id: 12,
          engine: 'NH',
          cabin: 'business',
          status: 'open',
          mileage: 24000,
          fees: '25990 JPY'
        })
      ],
      segments: [
        {
          id: 2,
          awardId: 2,
          position: 0,
          airline: 'NH',
          flight: 'NH860',
          aircraft: '789',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-05-04',
          departure: '14:25',
          arrival: '19:30',
          duration: 245,
          nextConnection: null,
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'I',
          updatedAt: '2027-05-01T00:00:00Z'
        }
      ]
    })

    expect(
      sortAwardsForOta([slowOneStop, fastNonstopCheaper], 'recommended', 'business').map((a) => a.id)
    ).toEqual([2, 1])
    expect(
      sortAwardsForOta([slowOneStop, fastNonstopCheaper], 'earliest_departure', 'business').map(
        (a) => a.id
      )
    ).toEqual([1, 2])
    expect(
      sortAwardsForOta([slowOneStop, fastNonstopCheaper], 'latest_departure', 'business').map(
        (a) => a.id
      )
    ).toEqual([2, 1])

    expect(formatDurationMinutes(260)).toBe('4h 20m')
    expect(formatRelativeFreshness('2027-05-01T00:00:00Z', Date.parse('2027-05-01T02:00:00Z'))).toBe(
      '2h ago'
    )
  })

  it('reorders programs deterministically and applies user program preference in grouped cards', () => {
    const all = ['NH', 'CX', 'AS', 'AV', 'BA']
    expect(orderByProgramPreference(all, (id) => id, ['BA', 'CX'])).toEqual([
      'BA',
      'CX',
      'NH',
      'AS',
      'AV'
    ])

    const movedUp = moveProgramInOrder(all, [], 'AS', 'up')
    expect(movedUp).toEqual(['NH', 'AS', 'CX', 'AV', 'BA'])
    expect(moveProgramInOrder(all, movedUp, 'NH', 'up')).toEqual(movedUp)
    expect(moveProgramInOrder(all, movedUp, 'AS', 'down')).toEqual(['NH', 'CX', 'AS', 'AV', 'BA'])

    const sharedSeg = {
      id: 1,
      awardId: 1,
      position: 0,
      airline: 'CX',
      flight: 'CX520',
      aircraft: '351',
      fromCity: 'HKG',
      toCity: 'NRT',
      date: '2027-05-04',
      departure: '10:30',
      arrival: '16:05',
      duration: 275,
      nextConnection: null,
      cabin: 'economy',
      stops: 0,
      lagDays: 0,
      bookingCode: 'X',
      updatedAt: '2027-05-01T00:00:00Z'
    }

    const cxAward = makeAward({
      id: 501,
      engine: 'CX',
      segments: [sharedSeg],
      offers: [makeOffer({ id: 501, engine: 'CX', cabin: 'economy', status: 'open', mileage: 12500 })]
    })
    const asAward = makeAward({
      id: 502,
      engine: 'AS',
      segments: [{ ...sharedSeg, id: 2, awardId: 502 }],
      offers: [makeOffer({ id: 502, engine: 'AS', cabin: 'economy', status: 'open', mileage: 7500 })]
    })

    // With custom programOrder ['CX', 'AS'], recommended sort orders program rows CX then AS
    const groupedPreferred = groupAwardsByPhysicalFlight(
      [cxAward, asAward],
      'recommended',
      'economy',
      ['CX', 'AS']
    )
    expect(groupedPreferred[0].programAwards.map((p) => p.engine)).toEqual(['CX', 'AS'])

    // With lowest_miles sort, price still takes priority (AS 7,500 < CX 12,500)
    const groupedPrice = groupAwardsByPhysicalFlight(
      [cxAward, asAward],
      'lowest_miles',
      'economy',
      ['CX', 'AS']
    )
    expect(groupedPrice[0].programAwards.map((p) => p.engine)).toEqual(['AS', 'CX'])
  })

  it('handles Target Scan Range calculations, auto-sync, shifting, presets, and 31-day clamping', () => {
    expect(MAX_SCAN_RANGE_DAYS).toBe(31)
    expect(diffDaysIso('2027-05-01', '2027-05-05')).toBe(4)

    // Clamping >31d ranges
    expect(clampScanRange('2027-05-01', '2027-06-15')).toEqual({
      startDate: '2027-05-01',
      endDate: '2027-05-31',
      dayCount: 31,
      clamped: true
    })
    expect(clampScanRange('2027-05-10', '2027-05-05')).toEqual({
      startDate: '2027-05-10',
      endDate: '2027-05-10',
      dayCount: 1,
      clamped: false
    })

    // Moving Scan Start past Scan End preserves previous range width (5d span -> 5d span)
    expect(updateScanRangeStart('2027-05-01', '2027-05-05', '2027-06-10')).toEqual({
      startDate: '2027-06-10',
      endDate: '2027-06-14',
      clamped: false
    })
    // Moving Scan Start earlier beyond 31d clamps Scan End
    expect(updateScanRangeStart('2027-06-01', '2027-06-10', '2027-05-01')).toEqual({
      startDate: '2027-05-01',
      endDate: '2027-05-31',
      clamped: true
    })

    // Moving Scan End before Scan Start snaps Start = End
    expect(updateScanRangeEnd('2027-05-10', '2027-05-04')).toEqual({
      startDate: '2027-05-04',
      endDate: '2027-05-04',
      clamped: false
    })
    // Moving Scan End >31d after Start clamps to Start + 30d
    expect(updateScanRangeEnd('2027-05-01', '2027-06-10')).toEqual({
      startDate: '2027-05-01',
      endDate: '2027-05-31',
      clamped: true
    })

    // Whole-range shifting and span presets
    expect(shiftScanRange('2027-05-01', '2027-05-05', 2)).toEqual({
      startDate: '2027-05-03',
      endDate: '2027-05-07'
    })
    expect(applyScanRangePreset('2027-05-01', 1)).toEqual({
      startDate: '2027-05-01',
      endDate: '2027-05-01'
    })
    expect(applyScanRangePreset('2027-05-01', 7)).toEqual({
      startDate: '2027-05-01',
      endDate: '2027-05-07'
    })
  })
})
