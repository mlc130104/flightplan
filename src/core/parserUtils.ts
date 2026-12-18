import type { Cabin } from '../types.js'
import { addDays } from './utils.js'

export type NormalizedAvailabilityStatus = 'open' | 'waitlisted' | 'unavailable' | 'unknown'

const UNAVAILABLE_EXACT = new Set([
  'unavailable',
  'not available',
  'not-available',
  'sold out',
  'soldout',
  'none',
  'n/a',
  'na',
  '-',
  '--',
  'closed',
  '0',
  'x',
  'full'
])

const WAITLIST_EXACT = new Set([
  'waitlist',
  'waitlisted',
  'waitlisting',
  'wait list',
  'wait listed',
  'wl',
  '@'
])

const OPEN_EXACT = new Set([
  'available',
  'open',
  'seats available',
  'seat available',
  '+'
])

/**
 * Normalizes raw carrier availability text into a strict status enum.
 * Negative/unavailable phrases are matched first so substrings like
 * `"unavailable"` or `"not available"` can never be misclassified as open.
 * Any blank, unknown-language, or unexpected structure returns `'unknown'`.
 */
export function normalizeAvailabilityStatus(raw: unknown): NormalizedAvailabilityStatus {
  if (typeof raw !== 'string') {
    return 'unknown'
  }
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!normalized) {
    return 'unknown'
  }

  // Reject HTML fragments or unexpected multi-line markup
  if (normalized.includes('<') || normalized.includes('>')) {
    return 'unknown'
  }

  if (UNAVAILABLE_EXACT.has(normalized)) {
    return 'unavailable'
  }
  if (/^(?:not available|unavailable|sold out|no seats? available)\b/.test(normalized)) {
    return 'unavailable'
  }

  if (WAITLIST_EXACT.has(normalized)) {
    return 'waitlisted'
  }
  if (/^(?:waitlist(?:ed|ing)?|wait list(?:ed)?)$/.test(normalized)) {
    return 'waitlisted'
  }

  if (OPEN_EXACT.has(normalized)) {
    return 'open'
  }
  const countMatch = /^([1-9]\d*)\s+seats?\s+(?:available|left)$/.exec(normalized)
  if (countMatch) {
    return 'open'
  }

  return 'unknown'
}

/**
 * Returns the cabin of the longest-duration segment in an itinerary.
 * Falls back to the first non-null cabin if segment durations are unavailable.
 */
export function computeLongestSegmentCabin(
  segments: ReadonlyArray<{ duration?: number | null; cabin?: Cabin | string | null }>,
  offerCabins?: readonly Cabin[]
): Cabin | null {
  if (segments.length === 0) {
    return offerCabins?.[0] ?? null
  }

  let bestDuration = -1
  let bestCabin: Cabin | null = null
  let firstCabin: Cabin | null = null

  for (let i = 0; i < segments.length; i++) {
    const rawCabin = offerCabins?.[i] ?? segments[i].cabin ?? null
    const cabin = rawCabin as Cabin | null
    if (cabin && !firstCabin) {
      firstCabin = cabin
    }
    const dur = segments[i].duration
    if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0 && cabin) {
      if (dur > bestDuration) {
        bestDuration = dur
        bestCabin = cabin
      }
    }
  }

  return bestCabin ?? firstCabin
}

export function computeItineraryArrivalIso(
  segments: ReadonlyArray<{ date: string; arrival: string; lagDays?: number }>
): { arrivalDate: string; arrivalTime: string } {
  if (segments.length === 0) {
    throw new Error('Cannot compute arrival for empty segment list')
  }
  const last = segments[segments.length - 1]
  const lag = typeof last.lagDays === 'number' && Number.isFinite(last.lagDays) ? last.lagDays : 0
  return {
    arrivalDate: lag === 0 ? last.date : addDays(last.date, lag),
    arrivalTime: last.arrival
  }
}
