import { DateTime } from 'luxon'

import { Award } from '../../core/Award.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import { computeLongestSegmentCabin } from '../../core/parserUtils.js'
import type { Results } from '../../core/Results.js'
import { Segment } from '../../core/Segment.js'
import { daysBetween, validAirportCode } from '../../core/utils.js'
import { getAircraft } from '../../data/store.js'
import type { Cabin } from '../../types.js'
import { decodeSvelteKitDataNdjson, extractSsrFlightResultsFromHtml } from './devalue.js'

interface AsCarrierInfo {
  carrierCode?: string
  flightNumber?: string | number
  carrierFullName?: string
}

interface AsSegmentEntry {
  publishingCarrier?: AsCarrierInfo
  displayCarrier?: AsCarrierInfo
  departureStation?: string
  arrivalStation?: string
  aircraftCode?: string | number
  aircraft?: string
  duration?: number
  departureTime?: string
  arrivalTime?: string
  nextDayArrival?: boolean
  nextDayDeparture?: boolean
  stopoverDuration?: number
  numberOfStops?: number
  operationalDisclosure?: string
}

interface AsFareSegmentMap {
  fareBasisCode?: string
  bookingCode?: string
  cabin?: string
}

interface AsSolutionEntry {
  grandTotal?: number
  atmosPoints?: number
  allPaxTotal?: number
  allPaxPoints?: number
  seatsRemaining?: number
  isDiscounted?: boolean
  mixedCabin?: boolean
  cabins?: string[]
  bookingCodes?: string[]
  fareBasisCodes?: string[]
  fareSegmentMapping?: AsFareSegmentMap[]
  refundable?: boolean
}

interface AsRowEntry {
  id?: string | number
  origin?: string
  destination?: string
  duration?: number
  segments?: AsSegmentEntry[]
  solutions?: Record<string, AsSolutionEntry | null | undefined>
  version?: string
}

interface AsResultsEnvelope {
  noFlights?: boolean
  departureStation?: string
  arrivalStation?: string
  rows?: AsRowEntry[]
  flightResults?: {
    departureStation?: string
    arrivalStation?: string
    rows?: AsRowEntry[]
  }
  payloads?: Array<{
    departureStation?: string
    arrivalStation?: string
    rows?: AsRowEntry[]
  }>
  ndjson?: string
  __ndjsonLines?: unknown[]
}

const AS_CABIN_TOKEN_MAP: Record<string, Cabin> = {
  COACH: 'economy',
  MAIN: 'economy',
  SAVER: 'economy',
  ECONOMY: 'economy',
  PARTNER_COACH: 'economy',
  PARTNER_ECONOMY: 'economy',
  PREMIUM_COACH: 'premium',
  PREMIUM_ECONOMY: 'premium',
  PARTNER_PREMIUM: 'premium',
  PARTNER_PREMIUM_ECONOMY: 'premium',
  PREMIUM: 'premium',
  BUSINESS: 'business',
  PARTNER_BUSINESS: 'business',
  UPPER: 'business',
  FIRST: 'first',
  PARTNER_FIRST: 'first'
}

function normalizeAsCabinToken(raw: string | undefined): Cabin {
  if (!raw) return 'economy'
  const token = raw.trim().toUpperCase().replace(/[\s-]+/g, '_')
  if (AS_CABIN_TOKEN_MAP[token]) {
    return AS_CABIN_TOKEN_MAP[token]
  }
  if (token.includes('FIRST')) return 'first'
  if (token.includes('BUSINESS') || token.includes('UPPER')) return 'business'
  if (token.includes('PREMIUM')) return 'premium'
  return 'economy'
}

function formatUsdFees(grandTotal: unknown): string | null {
  if (typeof grandTotal !== 'number' || !Number.isFinite(grandTotal) || grandTotal < 0) {
    return null
  }
  const formatted = grandTotal.toFixed(2).replace(/\.00$/, '')
  return `${formatted} USD`
}

interface CandidateSolution {
  solutionKey: string
  atmosPoints: number
  fees: string | null
  quantity: number
  exact: boolean
  segCabins: Cabin[]
  bookingCodes: Array<string | null>
  headlineCabin: Cabin
  isDiscounted: boolean
}

export class ASParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const rawJson =
      results.contents('json', 'results') ??
      (results.assets.json[0] ? results.contents('json', results.assets.json[0].name) : null)

    const rawHtmlCandidate =
      results.contents('html', 'results') ??
      (results.assets.html[0] ? results.contents('html', results.assets.html[0].name) : null)
    const rawHtml = typeof rawHtmlCandidate === 'string' ? rawHtmlCandidate : null

    const rows = this.extractRows(rawJson, rawHtml)
    if (rows.length === 0) {
      return []
    }

    const flights: Flight[] = []

    for (const row of rows) {
      const parsedFlight = this.parseRow(row)
      if (parsedFlight) {
        flights.push(parsedFlight)
      }
    }

    return flights
  }

  private extractRows(rawJson: unknown, rawHtml: string | null): AsRowEntry[] {
    if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
      const env = rawJson as AsResultsEnvelope
      if (env.noFlights) {
        return []
      }
      if (Array.isArray(env.rows)) {
        return env.rows
      }
      if (env.flightResults && Array.isArray(env.flightResults.rows)) {
        return env.flightResults.rows
      }
      if (Array.isArray(env.payloads)) {
        return env.payloads.flatMap((p) => (Array.isArray(p.rows) ? p.rows : []))
      }
      if (typeof env.ndjson === 'string') {
        const payloads = decodeSvelteKitDataNdjson(env.ndjson)
        return payloads.flatMap((p) => (Array.isArray(p.rows) ? (p.rows as AsRowEntry[]) : []))
      }
      if (Array.isArray(env.__ndjsonLines)) {
        const payloads = decodeSvelteKitDataNdjson(env.__ndjsonLines)
        return payloads.flatMap((p) => (Array.isArray(p.rows) ? (p.rows as AsRowEntry[]) : []))
      }
    }

    if (typeof rawHtml === 'string' && rawHtml.trim().length > 0) {
      const payloads = extractSsrFlightResultsFromHtml(rawHtml)
      return payloads.flatMap((p) => (Array.isArray(p.rows) ? (p.rows as AsRowEntry[]) : []))
    }

    throw new ParserError('Missing or invalid AS (Atmos Rewards) JSON/HTML results asset')
  }

  private parseRow(row: AsRowEntry): Flight | null {
    const rawSegs = row.segments
    if (!Array.isArray(rawSegs) || rawSegs.length === 0) {
      return null
    }

    const baseSegments: Array<{
      airline: string
      flight: string
      aircraft: string | null
      fromCity: string
      toCity: string
      date: string
      departure: string
      arrival: string
      stops: number
      lagDays: number
    }> = []

    for (const seg of rawSegs) {
      const carrier = (
        seg.displayCarrier?.carrierCode ??
        seg.publishingCarrier?.carrierCode ??
        ''
      )
        .trim()
        .toUpperCase()
      const flightNumRaw = String(
        seg.displayCarrier?.flightNumber ?? seg.publishingCarrier?.flightNumber ?? ''
      ).trim()
      const fromCity = (seg.departureStation ?? '').trim().toUpperCase()
      const toCity = (seg.arrivalStation ?? '').trim().toUpperCase()

      if (!carrier || !flightNumRaw || !validAirportCode(fromCity) || !validAirportCode(toCity)) {
        return null
      }

      if (!seg.departureTime || !seg.arrivalTime) {
        return null
      }

      const depDt = DateTime.fromISO(seg.departureTime, { setZone: true })
      const arrDt = DateTime.fromISO(seg.arrivalTime, { setZone: true })
      if (!depDt.isValid || !arrDt.isValid) {
        return null
      }

      const depDate = depDt.toISODate()!
      const arrDate = arrDt.toISODate()!
      const departure = depDt.toFormat('HH:mm')
      const arrival = arrDt.toFormat('HH:mm')
      const lagDays = daysBetween(depDate, arrDate)

      const eqpRaw = seg.aircraftCode !== undefined && seg.aircraftCode !== null
        ? String(seg.aircraftCode).trim()
        : ''
      const aircraft = eqpRaw ? (getAircraft(eqpRaw)?.icao ?? eqpRaw) : null

      // Note: `stopoverDuration` on AS segments is the inter-segment connection layover in minutes, NOT a technical stop.
      const technicalStops =
        typeof seg.numberOfStops === 'number' && seg.numberOfStops > 0
          ? Math.trunc(seg.numberOfStops)
          : 0

      baseSegments.push({
        airline: carrier,
        flight: `${carrier}${flightNumRaw}`,
        aircraft,
        fromCity,
        toCity,
        date: depDate,
        departure,
        arrival,
        stops: technicalStops,
        lagDays
      })
    }

    // Build provisional Segment instances to compute duration-weighted longest cabin & partner status
    const provisionalSegments = baseSegments.map(
      (s) =>
        new Segment({
          ...s,
          cabin: 'economy'
        })
    )

    const partner = this.isPartner(provisionalSegments)
    if (!this.query.partners && partner) {
      return null
    }

    const rawSolutions = row.solutions
    if (!rawSolutions || typeof rawSolutions !== 'object') {
      return null
    }

    const candidatesByCabin = new Map<Cabin, CandidateSolution[]>()

    for (const [solutionKey, sol] of Object.entries(rawSolutions)) {
      if (!sol || typeof sol !== 'object') continue
      const ptsRaw = Number(sol.atmosPoints)
      if (!Number.isFinite(ptsRaw) || ptsRaw <= 0) continue
      const atmosPoints = Math.round(ptsRaw)

      let quantity = this.query.quantity
      let exact = false
      if (typeof sol.seatsRemaining === 'number' && Number.isFinite(sol.seatsRemaining)) {
        const rem = Math.trunc(sol.seatsRemaining)
        if (rem <= 0 || rem < this.query.quantity) {
          continue
        }
        quantity = rem
        exact = rem <= 6
      }

      const segCabins: Cabin[] = []
      const bookingCodes: Array<string | null> = []

      for (let idx = 0; idx < baseSegments.length; idx++) {
        // Always derive cabin from `fareSegmentMapping[idx].cabin` or `cabins[idx]`, never from `bookingCode`
        const rawCabin = sol.fareSegmentMapping?.[idx]?.cabin ?? sol.cabins?.[idx]
        segCabins.push(normalizeAsCabinToken(rawCabin))

        const rawRbd = sol.fareSegmentMapping?.[idx]?.bookingCode ?? sol.bookingCodes?.[idx]
        bookingCodes.push(rawRbd ? String(rawRbd).trim().toUpperCase() : null)
      }

      const headlineCabin =
        computeLongestSegmentCabin(provisionalSegments, segCabins) ?? segCabins[0] ?? 'economy'

      const list = candidatesByCabin.get(headlineCabin) ?? []
      list.push({
        solutionKey,
        atmosPoints,
        fees: formatUsdFees(sol.grandTotal),
        quantity,
        exact,
        segCabins,
        bookingCodes,
        headlineCabin,
        isDiscounted: Boolean(sol.isDiscounted)
      })
      candidatesByCabin.set(headlineCabin, list)
    }

    if (candidatesByCabin.size === 0) {
      return null
    }

    const awards: Award[] = []
    let primaryCandidate: CandidateSolution | null = null

    for (const [cabin, list] of candidatesByCabin.entries()) {
      const sorted = [...list].sort((a, b) => {
        if (a.atmosPoints !== b.atmosPoints) return a.atmosPoints - b.atmosPoints
        if (a.isDiscounted !== b.isDiscounted) return a.isDiscounted ? -1 : 1
        return a.solutionKey.localeCompare(b.solutionKey)
      })

      // Emit up to 2 tiers per cabin on the same physical flight: lowest -> Saver (*S), second distinct price -> Flex (*F)
      const selectedTiers: Array<{ candidate: CandidateSolution; saver: boolean }> = []
      for (const cand of sorted) {
        if (selectedTiers.length === 0) {
          const explicitNonSaver =
            /ANYTIME|UNRESTRICTED/i.test(cand.solutionKey) && !cand.isDiscounted
          selectedTiers.push({ candidate: cand, saver: !explicitNonSaver })
        } else if (
          selectedTiers.length === 1 &&
          selectedTiers[0].saver &&
          cand.atmosPoints > selectedTiers[0].candidate.atmosPoints
        ) {
          selectedTiers.push({ candidate: cand, saver: false })
          break
        }
      }

      for (const { candidate, saver } of selectedTiers) {
        const fare = this.findFare(cabin, saver) ?? this.findFare(cabin, !saver)
        if (!fare) continue

        if (!primaryCandidate) {
          primaryCandidate = candidate
        }

        awards.push(
          new Award({
            engine: this.id,
            partner,
            fare,
            cabins: candidate.segCabins,
            quantity: candidate.quantity,
            requestedPassengers: this.query.quantity,
            exact: candidate.exact,
            waitlisted: false,
            mileageCost: candidate.atmosPoints,
            fees: candidate.fees,
            pricingBasis: 'per_passenger'
          })
        )
      }
    }

    if (awards.length === 0 || !primaryCandidate) {
      return null
    }

    const finalSegments = baseSegments.map(
      (s, idx) =>
        new Segment({
          ...s,
          cabin: primaryCandidate!.segCabins[idx] ?? 'economy',
          bookingCode: primaryCandidate!.bookingCodes[idx] ?? null
        })
    )

    return new Flight(finalSegments, awards)
  }
}
