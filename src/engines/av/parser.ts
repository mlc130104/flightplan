import { DateTime } from 'luxon'

import { Award } from '../../core/Award.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import { computeLongestSegmentCabin } from '../../core/parserUtils.js'
import type { Results } from '../../core/Results.js'
import { Segment } from '../../core/Segment.js'
import { daysBetween, validAirportCode, validDate } from '../../core/utils.js'
import { getAircraft } from '../../data/store.js'
import type { Cabin } from '../../types.js'

interface AvFlightDetailEntry {
  id?: string
  departingCityCode?: string
  arrivalCityCode?: string
  departingDate?: string
  arrivalDate?: string
  departingTime?: string
  arrivalTime?: string
  marketingCompany?: string
  operatedCompany?: string
  flightNumber?: string | number
  numberOfStops?: number
  operatedBy?: string
}

interface AvProductFlightEntry {
  id?: string
  miles?: number
  eqp?: string
  cabCode?: number | string
  class?: string
  remainingSeats?: number
  soldOut?: boolean
}

interface AvProductEntry {
  id?: number | string
  title?: string
  cabinName?: string
  cabinCode?: number | string
  totalMiles?: string | number
  regularMiles?: string | number
  totalMilesAllPaxes?: string | number
  soldOut?: boolean
  notApplicable?: boolean
  productType?: string
  pricingType?: string
  rdmDiscounts?: string
  detailByDiscount?: string
  totalTaxesUsd?: string | number
  usdTaxValue?: string | number
  flights?: AvProductFlightEntry[]
}

interface AvTripEntry {
  departingCityCode?: string
  arrivalCityCode?: string
  departingTime?: string
  departingDate?: string
  arrivalTime?: string
  duration?: string
  numberOfStops?: number
  multipleCabins?: boolean
  multipleFlights?: boolean
  operators?: string
  usdTaxValue?: string | number
  totalTaxesUsd?: string | number
  products?: AvProductEntry[]
  flightsDetail?: AvFlightDetailEntry[]
}

interface AvFindFlightResponse {
  status?: string
  tripsList?: AvTripEntry[] | null
  findFlight?: AvFindFlightResponse
}

const RE_TIME = /^(\d{1,2}):(\d{2})$/
const RE_FLIGHT_ID = /^([A-Z0-9]{2})\s*0*(\d+[A-Z]?)$/i

function normalizeTime(raw: string | undefined): string | null {
  if (!raw) return null
  const m = raw.trim().match(RE_TIME)
  if (!m) return null
  return `${m[1].padStart(2, '0')}:${m[2]}`
}

function normalizeAvCabin(cabCode: number | string | undefined, cabinName?: string): Cabin {
  const numeric = Number(cabCode)
  if (numeric === 3) return 'first'
  if (numeric === 2) return 'business'
  if (numeric === 4) return 'premium'
  if (numeric === 1) return 'economy'

  const lower = (cabinName ?? '').toLowerCase()
  if (lower.includes('first')) return 'first'
  if (lower.includes('business') || lower.includes('ejecutiva')) return 'business'
  if (lower.includes('premium')) return 'premium'
  return 'economy'
}

/**
 * Excludes gated *lifemiles+* subscription discounts (`AD`, `SD`, `DD`, `RD` / `42Plan*`)
 * while preserving all public regular fares (`AP`, `ST`, `SR`, `DY`).
 */
export function isGatedLifemilesPlusProduct(product: AvProductEntry): boolean {
  const pricingType = (product.pricingType ?? '').trim().toUpperCase()
  if (pricingType.length >= 2 && pricingType.endsWith('D')) {
    return true
  }
  const discountInfo = `${product.detailByDiscount ?? ''} ${product.rdmDiscounts ?? ''}`
  if (/lifemiles\+|42plan/i.test(discountInfo)) {
    return true
  }
  return false
}

function parsePositiveNumber(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const cleaned = typeof raw === 'string' ? raw.replace(/,/g, '').trim() : raw
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0) return null
  return num
}

function formatUsdFees(raw: string | number | undefined): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  const cleaned = typeof raw === 'string' ? raw.replace(/,/g, '').trim() : raw
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num < 0) return null
  const formatted = num.toFixed(2).replace(/\.00$/, '')
  return `${formatted} USD`
}

function parseFlightIdParts(rawId: string | undefined): { carrier: string; flight: string } | null {
  if (!rawId) return null
  const m = rawId.trim().match(RE_FLIGHT_ID)
  if (!m) return null
  const carrier = m[1].toUpperCase()
  const num = m[2].toUpperCase()
  return { carrier, flight: `${carrier}${num}` }
}

function inferArrivalDateFromDuration(
  depDate: string,
  depTime: string,
  arrTime: string,
  durationStr: string | undefined
): string {
  const depDt = DateTime.fromISO(`${depDate}T${depTime}`, { zone: 'utc' })
  if (!depDt.isValid) return depDate
  const durMatch = (durationStr ?? '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (durMatch) {
    const estArr = depDt.plus({
      hours: Number(durMatch[1]),
      minutes: Number(durMatch[2])
    })
    const arrClock = DateTime.fromISO(`${estArr.toISODate()}T${arrTime}`, { zone: 'utc' })
    if (arrClock.isValid) {
      return estArr.toISODate()!
    }
  }
  return arrTime < depTime ? depDt.plus({ days: 1 }).toISODate()! : depDate
}

interface BaseSegmentInfo {
  id: string
  airline: string
  flight: string
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  stops: number
  lagDays: number
}

interface CandidateOffer {
  productId: string
  pricingType: string
  bundleTitle: string
  miles: number
  fees: string | null
  quantity: number
  exact: boolean
  segCabins: Cabin[]
  bookingCodes: Array<string | null>
  equipmentCodes: Array<string | null>
  headlineCabin: Cabin
}

export class AVParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const rawJson =
      results.contents('json', 'results') ??
      (results.assets.json[0] ? results.contents('json', results.assets.json[0].name) : null)

    const payload = this.extractPayload(rawJson)
    if (!payload.tripsList || payload.tripsList.length === 0) {
      return []
    }

    const flights: Flight[] = []
    for (const trip of payload.tripsList) {
      const parsed = this.parseTrip(trip)
      if (parsed) {
        flights.push(parsed)
      }
    }
    return flights
  }

  private extractPayload(rawJson: unknown): AvFindFlightResponse {
    if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
      throw new ParserError('Missing or invalid AV (LifeMiles) JSON results asset')
    }
    const env = rawJson as AvFindFlightResponse
    const target =
      env.findFlight && typeof env.findFlight === 'object' ? env.findFlight : env

    if (target.status && target.status.toLowerCase() !== 'success') {
      throw new ParserError(`LifeMiles response returned non-success status: ${target.status}`)
    }

    if (target.tripsList !== undefined && target.tripsList !== null && !Array.isArray(target.tripsList)) {
      throw new ParserError('Invalid LifeMiles tripsList shape')
    }

    // Sold-out dates legitimately return `{ status: "success", tripsList: null }`
    if (!('tripsList' in target) && !target.status) {
      throw new ParserError('Missing LifeMiles find-flight-private payload fields')
    }

    return target
  }

  private buildBaseSegments(trip: AvTripEntry, products: AvProductEntry[]): BaseSegmentInfo[] | null {
    if (Array.isArray(trip.flightsDetail) && trip.flightsDetail.length > 0) {
      const segs: BaseSegmentInfo[] = []
      for (const fd of trip.flightsDetail) {
        const fromCity = (fd.departingCityCode ?? '').trim().toUpperCase()
        const toCity = (fd.arrivalCityCode ?? '').trim().toUpperCase()
        const depDate = (fd.departingDate ?? '').trim()
        const arrDate = (fd.arrivalDate ?? depDate).trim()
        const departure = normalizeTime(fd.departingTime)
        const arrival = normalizeTime(fd.arrivalTime)

        if (
          !validAirportCode(fromCity) ||
          !validAirportCode(toCity) ||
          !validDate(depDate) ||
          !validDate(arrDate) ||
          !departure ||
          !arrival
        ) {
          return null
        }

        const parsedFromId = parseFlightIdParts(fd.id)
        const mkt = (fd.marketingCompany ?? parsedFromId?.carrier ?? '').trim().toUpperCase()
        const num = fd.flightNumber !== undefined && fd.flightNumber !== null
          ? String(fd.flightNumber).trim().replace(/^0+(?=\d)/, '')
          : parsedFromId
            ? parsedFromId.flight.slice(parsedFromId.carrier.length)
            : ''
        if (!mkt || !num) {
          return null
        }

        const op = (fd.operatedCompany ?? mkt).trim().toUpperCase()
        const flightDesignator = `${mkt}${num}`
        const stops =
          typeof fd.numberOfStops === 'number' && fd.numberOfStops > 0
            ? Math.trunc(fd.numberOfStops)
            : 0

        segs.push({
          id: (fd.id ?? flightDesignator).trim().toUpperCase(),
          airline: op || mkt,
          flight: flightDesignator,
          fromCity,
          toCity,
          date: depDate,
          departure,
          arrival,
          stops,
          lagDays: daysBetween(depDate, arrDate)
        })
      }
      return segs
    }

    // Fallback for simplified nonstop responses omitting `flightsDetail`
    const firstProductFlight = products.find((p) => Array.isArray(p.flights) && p.flights.length === 1)?.flights?.[0]
    const parts = parseFlightIdParts(firstProductFlight?.id)
    const fromCity = (trip.departingCityCode ?? '').trim().toUpperCase()
    const toCity = (trip.arrivalCityCode ?? '').trim().toUpperCase()
    const depDate = (trip.departingDate ?? '').trim()
    const departure = normalizeTime(trip.departingTime)
    const arrival = normalizeTime(trip.arrivalTime)

    if (
      !parts ||
      !validAirportCode(fromCity) ||
      !validAirportCode(toCity) ||
      !validDate(depDate) ||
      !departure ||
      !arrival
    ) {
      return null
    }

    const arrDate = inferArrivalDateFromDuration(depDate, departure, arrival, trip.duration)
    return [
      {
        id: parts.flight,
        airline: parts.carrier,
        flight: parts.flight,
        fromCity,
        toCity,
        date: depDate,
        departure,
        arrival,
        stops: typeof trip.numberOfStops === 'number' && trip.numberOfStops > 0 ? Math.trunc(trip.numberOfStops) : 0,
        lagDays: daysBetween(depDate, arrDate)
      }
    ]
  }

  private parseTrip(trip: AvTripEntry): Flight | null {
    const products = Array.isArray(trip.products) ? trip.products : []
    if (products.length === 0) {
      return null
    }

    const baseSegments = this.buildBaseSegments(trip, products)
    if (!baseSegments || baseSegments.length === 0) {
      return null
    }

    const provisionalSegments = baseSegments.map(
      (s) =>
        new Segment({
          airline: s.airline,
          flight: s.flight,
          fromCity: s.fromCity,
          toCity: s.toCity,
          date: s.date,
          departure: s.departure,
          arrival: s.arrival,
          stops: s.stops,
          lagDays: s.lagDays,
          cabin: 'economy'
        })
    )

    const partner = this.isPartner(provisionalSegments)
    if (!this.query.partners && partner) {
      return null
    }

    const candidatesByCabin = new Map<Cabin, CandidateOffer[]>()

    for (const product of products) {
      if (!product || product.soldOut || product.notApplicable) continue
      if (isGatedLifemilesPlusProduct(product)) continue

      const milesRaw = parsePositiveNumber(product.totalMiles)
      if (milesRaw === null) continue
      const miles = Math.round(milesRaw)

      const prodFlights = Array.isArray(product.flights) ? product.flights : []
      if (prodFlights.length === 0) continue

      const matchedProdFlights: AvProductFlightEntry[] = []
      let seatsMin = Number.POSITIVE_INFINITY
      let hasExplicitSeats = false
      let anySoldOutSeg = false

      for (let i = 0; i < baseSegments.length; i++) {
        const segId = baseSegments[i].id
        const pf =
          prodFlights.find((f) => (f.id ?? '').trim().toUpperCase() === segId) ??
          prodFlights[i]
        if (!pf || pf.soldOut) {
          anySoldOutSeg = true
          break
        }
        matchedProdFlights.push(pf)
        if (typeof pf.remainingSeats === 'number' && Number.isFinite(pf.remainingSeats)) {
          hasExplicitSeats = true
          seatsMin = Math.min(seatsMin, Math.trunc(pf.remainingSeats))
        }
      }

      if (anySoldOutSeg) continue

      let quantity = this.query.quantity
      let exact = false
      if (hasExplicitSeats) {
        if (seatsMin <= 0 || seatsMin < this.query.quantity) {
          continue
        }
        quantity = seatsMin
        exact = true
      }

      const segCabins = matchedProdFlights.map((pf) =>
        normalizeAvCabin(pf.cabCode ?? product.cabinCode, product.cabinName)
      )
      const bookingCodes = matchedProdFlights.map((pf) =>
        pf.class ? pf.class.trim().toUpperCase() : null
      )
      const equipmentCodes = matchedProdFlights.map((pf) => {
        const rawEqp = (pf.eqp ?? '').trim()
        return rawEqp ? (getAircraft(rawEqp)?.icao ?? rawEqp) : null
      })

      const headlineCabin =
        computeLongestSegmentCabin(provisionalSegments, segCabins) ??
        normalizeAvCabin(product.cabinCode, product.cabinName)

      // Per-passenger USD tax (`usdTaxValue`), never `totalTaxesUsd` which scales by party size
      const fees = formatUsdFees(product.usdTaxValue ?? trip.usdTaxValue)

      const list = candidatesByCabin.get(headlineCabin) ?? []
      list.push({
        productId: String(product.id ?? ''),
        pricingType: (product.pricingType ?? '').trim().toUpperCase(),
        bundleTitle: (product.title ?? '').trim().toUpperCase(),
        miles,
        fees,
        quantity,
        exact,
        segCabins,
        bookingCodes,
        equipmentCodes,
        headlineCabin
      })
      candidatesByCabin.set(headlineCabin, list)
    }

    if (candidatesByCabin.size === 0) {
      return null
    }

    const awards: Award[] = []
    let primaryCandidate: CandidateOffer | null = null

    for (const [cabin, list] of candidatesByCabin.entries()) {
      const sorted = [...list].sort((a, b) => {
        if (a.miles !== b.miles) return a.miles - b.miles
        return a.productId.localeCompare(b.productId)
      })

      const selectedTiers: Array<{ candidate: CandidateOffer; saver: boolean }> = []
      for (const cand of sorted) {
        if (selectedTiers.length === 0) {
          const isDynamicOnly = cand.pricingType === 'DY'
          selectedTiers.push({ candidate: cand, saver: !isDynamicOnly })
        } else if (
          selectedTiers.length === 1 &&
          cand.miles > selectedTiers[0].candidate.miles
        ) {
          // If the lowest tier was dynamic (`saver: false`), skip duplicate Flex; otherwise emit 1 Flex bundle
          if (selectedTiers[0].saver) {
            selectedTiers.push({ candidate: cand, saver: false })
          }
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
            mileageCost: candidate.miles,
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
          airline: s.airline,
          flight: s.flight,
          aircraft: primaryCandidate!.equipmentCodes[idx] ?? null,
          fromCity: s.fromCity,
          toCity: s.toCity,
          date: s.date,
          departure: s.departure,
          arrival: s.arrival,
          stops: s.stops,
          lagDays: s.lagDays,
          cabin: primaryCandidate!.segCabins[idx] ?? 'economy',
          bookingCode: primaryCandidate!.bookingCodes[idx] ?? null
        })
    )

    return new Flight(finalSegments, awards)
  }
}
