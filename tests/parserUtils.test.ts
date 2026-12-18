import { describe, expect, it } from 'vitest'

import {
  computeItineraryArrivalIso,
  computeLongestSegmentCabin,
  normalizeAvailabilityStatus
} from '../src/core/parserUtils.js'

describe('Parser Status Normalization & Longest-Segment Helpers (Review 06)', () => {
  it('never misclassifies "unavailable" or "not available" as open', () => {
    expect(normalizeAvailabilityStatus('Unavailable')).toBe('unavailable')
    expect(normalizeAvailabilityStatus('Not Available')).toBe('unavailable')
    expect(normalizeAvailabilityStatus('not available for this flight')).toBe('unavailable')
    expect(normalizeAvailabilityStatus('Sold Out')).toBe('unavailable')
    expect(normalizeAvailabilityStatus('-')).toBe('unavailable')
    expect(normalizeAvailabilityStatus('0')).toBe('unavailable')
  })

  it('recognizes exact open and waitlisted tokens', () => {
    expect(normalizeAvailabilityStatus('Available')).toBe('open')
    expect(normalizeAvailabilityStatus('Open')).toBe('open')
    expect(normalizeAvailabilityStatus('2 seats available')).toBe('open')
    expect(normalizeAvailabilityStatus('1 seat left')).toBe('open')
    expect(normalizeAvailabilityStatus('Waitlisted')).toBe('waitlisted')
    expect(normalizeAvailabilityStatus('Waitlist')).toBe('waitlisted')
    expect(normalizeAvailabilityStatus('@')).toBe('waitlisted')
  })

  it('returns unknown for blank, unknown-language, or unexpected structures', () => {
    expect(normalizeAvailabilityStatus('')).toBe('unknown')
    expect(normalizeAvailabilityStatus('   ')).toBe('unknown')
    expect(normalizeAvailabilityStatus(null)).toBe('unknown')
    expect(normalizeAvailabilityStatus(undefined)).toBe('unknown')
    expect(normalizeAvailabilityStatus(123)).toBe('unknown')
    expect(normalizeAvailabilityStatus('空席あり')).toBe('unknown')
    expect(normalizeAvailabilityStatus('<span>Available</span>')).toBe('unknown')
  })

  it('computes longest-segment cabin and arrival date with lagDays', () => {
    // Short Business feeder (90m) + long-haul Economy leg (620m) -> longest cabin is economy
    const longest = computeLongestSegmentCabin(
      [
        { duration: 90, cabin: 'business' },
        { duration: 620, cabin: 'economy' }
      ],
      ['business', 'economy']
    )
    expect(longest).toBe('economy')

    const arrival = computeItineraryArrivalIso([
      { date: '2027-01-31', arrival: '04:20', lagDays: 1 }
    ])
    expect(arrival).toEqual({ arrivalDate: '2027-02-01', arrivalTime: '04:20' })
  })
})
