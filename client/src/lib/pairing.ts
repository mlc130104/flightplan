import type { AwardWithSegments, Cabin, OfferRow } from '../types'

const CABIN_ORDER: Record<Cabin, number> = {
  first: 0,
  business: 1,
  premium: 2,
  economy: 3
}

function addDaysIso(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function getArrivalInfo(award: Pick<AwardWithSegments, 'date' | 'segments'>): {
  arrivalDate: string
  arrivalTime: string
} {
  if (award.segments.length === 0) {
    return { arrivalDate: award.date, arrivalTime: '23:59' }
  }
  const last = award.segments[award.segments.length - 1]
  const lag = typeof last.lagDays === 'number' ? last.lagDays : 0
  return {
    arrivalDate: lag === 0 ? last.date : addDaysIso(last.date, lag),
    arrivalTime: last.arrival
  }
}

export function getLongestSegmentCabin(
  award: Pick<AwardWithSegments, 'cabin' | 'longestCabin' | 'segments'>,
  offer?: Pick<OfferRow, 'cabin' | 'longestCabin' | 'segmentCabins'>
): Cabin {
  if (offer?.longestCabin) return offer.longestCabin
  if (award.longestCabin) return award.longestCabin

  let bestDur = -1
  let bestCabin: Cabin | null = null
  for (let i = 0; i < award.segments.length; i++) {
    const seg = award.segments[i]
    const cab = (offer?.segmentCabins[i] ?? seg.cabin ?? offer?.cabin ?? award.cabin) as Cabin | null
    if (cab && seg.duration !== null && seg.duration > bestDur) {
      bestDur = seg.duration
      bestCabin = cab
    }
  }
  return bestCabin ?? offer?.cabin ?? award.cabin
}

export function hasCabinDowngrade(advertisedCabin: Cabin, longestCabin: Cabin): boolean {
  return CABIN_ORDER[longestCabin] > CABIN_ORDER[advertisedCabin]
}

export type ReturnCompatibilityStatus =
  | 'confirmed_pair'
  | 'separately_observed'
  | 'invalid_before_arrival'

export interface ReturnCompatibilityResult {
  status: ReturnCompatibilityStatus
  reason: string
}

export function evaluateReturnCompatibility(
  pinnedOutbound: AwardWithSegments,
  candidateReturn: AwardWithSegments
): ReturnCompatibilityResult {
  const arrival = getArrivalInfo(pinnedOutbound)
  const departDate = candidateReturn.segments[0]?.date ?? candidateReturn.date
  const departTime = candidateReturn.segments[0]?.departure ?? '00:00'

  if (
    departDate < arrival.arrivalDate ||
    (departDate === arrival.arrivalDate && departTime < arrival.arrivalTime)
  ) {
    return {
      status: 'invalid_before_arrival',
      reason: `Departs ${departDate} ${departTime} before outbound arrives (${arrival.arrivalDate} ${arrival.arrivalTime})`
    }
  }

  const sameConfirmedPair =
    pinnedOutbound.requestId !== null &&
    candidateReturn.requestId !== null &&
    pinnedOutbound.requestId === candidateReturn.requestId &&
    (pinnedOutbound.offers.some((o) => o.isConfirmedPair === 1) ||
      candidateReturn.offers.some((o) => o.isConfirmedPair === 1))

  if (sameConfirmedPair) {
    return {
      status: 'confirmed_pair',
      reason: 'Confirmed roundtrip pair from the same search'
    }
  }

  return {
    status: 'separately_observed',
    reason: 'Separately observed return leg (verify combined pricing)'
  }
}

export function isDateBeforeOutboundArrival(
  dateIso: string,
  pinnedOutbound: AwardWithSegments | null
): boolean {
  if (!pinnedOutbound) return false
  const arrival = getArrivalInfo(pinnedOutbound)
  return dateIso < arrival.arrivalDate
}
