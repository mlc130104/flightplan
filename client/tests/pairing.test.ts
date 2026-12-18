import { describe, expect, it } from 'vitest'

import {
  evaluateReturnCompatibility,
  getArrivalInfo,
  getLongestSegmentCabin,
  hasCabinDowngrade
} from '../src/lib/pairing'
import type { AwardWithSegments } from '../src/types'

function makeAward(overrides: Partial<AwardWithSegments>): AwardWithSegments {
  return {
    id: 1,
    requestId: 10,
    engine: 'NH',
    partner: 0,
    fromCity: 'HKG',
    toCity: 'HND',
    date: '2027-01-31',
    cabin: 'business',
    longestCabin: 'business',
    mixed: 0,
    duration: 245,
    stops: 0,
    quantity: 2,
    mileage: 35000,
    fees: '124.50 USD',
    fares: 'CS+',
    itineraryKey: null,
    legDirection: 'outbound',
    capturedAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
    segments: [],
    offers: [],
    ...overrides
  }
}

describe('Cross-Month Roundtrip Pairing & Longest-Segment Cabin (Review 02)', () => {
  it('flags returns departing before a Jan 31 outbound arriving Feb 1', () => {
    const pinnedJan31 = makeAward({
      id: 1,
      requestId: 10,
      date: '2027-01-31',
      segments: [
        {
          id: 1,
          awardId: 1,
          position: 0,
          airline: 'NH',
          flight: 'NH822',
          aircraft: '789',
          fromCity: 'HKG',
          toCity: 'HND',
          date: '2027-01-31',
          departure: '23:15',
          arrival: '04:20',
          duration: 245,
          nextConnection: null,
          cabin: 'business',
          stops: 0,
          lagDays: 1,
          bookingCode: 'I',
          updatedAt: '2027-01-01'
        }
      ]
    })

    expect(getArrivalInfo(pinnedJan31)).toEqual({
      arrivalDate: '2027-02-01',
      arrivalTime: '04:20'
    })

    const tooEarlyFeb1 = makeAward({
      id: 2,
      requestId: 11,
      fromCity: 'HND',
      toCity: 'HKG',
      date: '2027-02-01',
      legDirection: 'inbound',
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
          date: '2027-02-01',
          departure: '03:10',
          arrival: '07:10',
          duration: 300,
          nextConnection: null,
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'U',
          updatedAt: '2027-01-01'
        }
      ]
    })

    expect(evaluateReturnCompatibility(pinnedJan31, tooEarlyFeb1).status).toBe(
      'invalid_before_arrival'
    )

    const separateFeb4 = makeAward({
      id: 3,
      requestId: 12,
      fromCity: 'HND',
      toCity: 'HKG',
      date: '2027-02-04',
      legDirection: 'inbound',
      segments: [
        {
          id: 3,
          awardId: 3,
          position: 0,
          airline: 'NH',
          flight: 'NH859',
          aircraft: '789',
          fromCity: 'HND',
          toCity: 'HKG',
          date: '2027-02-04',
          departure: '08:50',
          arrival: '12:45',
          duration: 295,
          nextConnection: null,
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'I',
          updatedAt: '2027-01-01'
        }
      ]
    })

    expect(evaluateReturnCompatibility(pinnedJan31, separateFeb4).status).toBe(
      'separately_observed'
    )

    const confirmedPairFeb4 = makeAward({
      ...separateFeb4,
      requestId: 10,
      offers: [
        {
          id: 99,
          awardId: 3,
          requestId: 10,
          engine: 'NH',
          legDirection: 'inbound',
          fareCode: 'CS',
          fareName: 'Business',
          saver: 1,
          cabin: 'business',
          segmentCabins: ['business'],
          longestCabin: 'business',
          mixed: 0,
          status: 'open',
          requestedPassengers: 2,
          seatsKnown: 2,
          seatsExact: 0,
          mileage: 35000,
          cashAmount: 124.5,
          cashCurrency: 'USD',
          fees: '124.50 USD',
          pricingBasis: 'roundtrip',
          isConfirmedPair: 1,
          updatedAt: '2027-01-01'
        }
      ]
    })

    expect(evaluateReturnCompatibility(pinnedJan31, confirmedPairFeb4).status).toBe(
      'confirmed_pair'
    )
  })

  it('surfaces longest-segment cabin when a short Business feeder precedes long Economy flight', () => {
    const mixed = makeAward({
      cabin: 'business',
      longestCabin: null,
      mixed: 1,
      segments: [
        {
          id: 10,
          awardId: 1,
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
          cabin: 'business',
          stops: 0,
          lagDays: 0,
          bookingCode: 'I',
          updatedAt: '2027-01-01'
        },
        {
          id: 11,
          awardId: 1,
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
          cabin: 'economy',
          stops: 0,
          lagDays: 0,
          bookingCode: 'X',
          updatedAt: '2027-01-01'
        }
      ]
    })

    const longest = getLongestSegmentCabin(mixed)
    expect(longest).toBe('economy')
    expect(hasCabinDowngrade(mixed.cabin, longest)).toBe(true)
  })
})
