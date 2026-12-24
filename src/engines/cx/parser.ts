import { DateTime } from 'luxon'

import { Award } from '../../core/Award.js'
import { Flight } from '../../core/Flight.js'
import { Parser, ParserError } from '../../core/Parser.js'
import type { Results } from '../../core/Results.js'
import { Segment } from '../../core/Segment.js'
import { daysBetween, validAirportCode } from '../../core/utils.js'
import { getAircraft } from '../../data/store.js'
import type { Cabin } from '../../types.js'

interface CxCabinEntry {
  code?: string
  status?: string | number
}

interface CxSegmentEntry {
  originLocation: string
  destinationLocation: string
  destinationDate: number
  numberOfStops?: number | string
  equipment?: string
  flightIdentifier: {
    marketingAirline: string
    flightNumber: string | number
    originDate: number
  }
  cabins?: Record<string, CxCabinEntry | undefined>
}

interface CxFlightEntry {
  id?: string | number
  flightId?: string | number
  bookable?: boolean
  flightIdString?: string
  segments?: CxSegmentEntry[]
}

interface CxBoundEntry {
  flights?: CxFlightEntry[]
}

interface CxBoundAssociation {
  lsa?: number
  flightId?: string | number
  fareFamily?: string
}

interface CxUpsellAssociation {
  recoId?: string | number
  boundAssociations?: CxBoundAssociation[]
}

interface CxCashAmount {
  amount?: number
  currency?: string
}

interface CxTravellerPrice {
  quantity?: number
  priceForOneTravellerOfThisType?: {
    totalTaxes?: { cashAmount?: CxCashAmount }
  }
  priceForAllTravellersOfThisType?: {
    totalTaxes?: { cashAmount?: CxCashAmount }
  }
}

interface CxUpsellRecommendation {
  rbdsPerBound?: Array<{
    segmentRBDs?: Record<string, { code?: string; isWaitlisted?: boolean } | undefined>
  }>
  recommendationPrice?: {
    price?: {
      totalTaxes?: { cashAmount?: CxCashAmount }
    }
    pricePerTravellerTypes?: Record<string, CxTravellerPrice | undefined>
  }
}

interface CxLocationDictEntry {
  dictionaryKey?: string
  type?: string
  code?: string
  parent?: string
}

interface CxPageBom {
  dictionaries?: {
    classNameDictionary?: Record<string, string>
    values?: Record<string, Record<string, CxLocationDictEntry>>
  }
  modelObject?: {
    step?: string
    isContainingErrors?: boolean
    messages?: Array<{ source?: string; type?: string; code?: string; text?: string; subText?: string }>
    milesInfoMap?: Record<string, string>
    availabilities?: {
      upsell?: {
        bounds?: CxBoundEntry[]
        associations?: Record<string, CxUpsellAssociation | undefined>
        recommendations?: Record<string, CxUpsellRecommendation | undefined>
      }
    }
  }
}

interface CxEnvelope {
  noFlights?: boolean
  pageBom?: string | CxPageBom | Array<string | CxPageBom>
  milesInfo?: Record<string, number>
  modelObject?: CxPageBom['modelObject']
  dictionaries?: CxPageBom['dictionaries']
}

type NormalizedSegStatus =
  | { kind: 'open'; seats: number }
  | { kind: 'waitlisted' }
  | { kind: 'unavailable' }
  | { kind: 'missing' }

const CABIN_CODE_MAP: Record<string, Cabin> = {
  F: 'first',
  B: 'business',
  N: 'premium',
  E: 'economy',
  R: 'economy'
}

const TIER_SUFFIX_MAP: Record<string, string> = {
  STD: 'S',
  PT1: '1',
  PT2A: '2',
  PT2: '2'
}

const MILES_CABIN_MAP: Record<Cabin, string> = {
  economy: 'ECO',
  premium: 'PEY',
  business: 'BUS',
  first: 'FIR'
}

const FARE_FAMILY_CABIN_MAP: Record<string, Cabin> = {
  ECO: 'economy',
  PEY: 'premium',
  BUS: 'business',
  FIR: 'first'
}

const CABIN_DISPLAY_ORDER: Cabin[] = ['first', 'business', 'premium', 'economy']

interface CalendarAwardCandidate {
  cabin: Cabin
  tierSuffix: string
  quantity: number
  waitlisted: boolean
  fees: string | null
  fareFamily: string
}

export class CXParser extends Parser {
  parse(results: Results): Array<Flight | Award> {
    const raw =
      results.contents('json', 'results') ??
      (results.assets.json[0] ? results.contents('json', results.assets.json[0].name) : null)

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ParserError('Missing or invalid CX JSON results asset')
    }

    const envelope = raw as CxEnvelope
    const milesInfo = envelope.milesInfo
    const pageBoms = this.extractPageBoms(envelope)

    if (pageBoms.length === 0) {
      return []
    }

    const allFlights: Flight[] = []

    for (const pageBom of pageBoms) {
      if (!this.validatePageBom(pageBom)) {
        continue
      }
      const locationMap = this.buildLocationMap(pageBom)
      const upsell = pageBom.modelObject?.availabilities?.upsell
      const bounds = upsell?.bounds ?? []
      const hasCalendarData =
        Boolean(upsell?.associations && Object.keys(upsell.associations).length > 0) &&
        Boolean(upsell?.recommendations)

      if (hasCalendarData) {
        allFlights.push(
          ...this.parseCalendarBounds(
            bounds,
            upsell!.associations!,
            upsell!.recommendations!,
            locationMap,
            milesInfo,
            pageBom.modelObject?.milesInfoMap
          )
        )
        continue
      }

      for (const bound of bounds) {
        for (const flightEntry of bound.flights ?? []) {
          const parsedFlight = this.parseFlightEntry(flightEntry, locationMap, milesInfo)
          if (parsedFlight) {
            allFlights.push(parsedFlight)
          }
        }
      }
    }

    return allFlights
  }

  private extractPageBoms(envelope: CxEnvelope): CxPageBom[] {
    if (envelope.noFlights && Array.isArray(envelope.pageBom) && envelope.pageBom.length === 0) {
      return []
    }

    if (envelope.pageBom !== undefined) {
      const items = Array.isArray(envelope.pageBom) ? envelope.pageBom : [envelope.pageBom]
      if (items.length === 0) {
        return []
      }
      return items.map((item) => {
        if (typeof item === 'string') {
          try {
            return JSON.parse(item) as CxPageBom
          } catch {
            throw new ParserError('Failed to parse double-encoded CX pageBom JSON')
          }
        }
        if (item && typeof item === 'object') {
          return item
        }
        throw new ParserError('Unexpected CX pageBom entry type')
      })
    }

    if (envelope.modelObject) {
      return [
        {
          modelObject: envelope.modelObject,
          dictionaries: envelope.dictionaries
        }
      ]
    }

    throw new ParserError('Unexpected CX response structure: missing pageBom/modelObject')
  }

  private validatePageBom(pageBom: CxPageBom): boolean {
    const model = pageBom.modelObject
    if (!model) {
      throw new ParserError('Unexpected CX pageBom structure: missing modelObject')
    }
    if (model.step === 'Error' || model.isContainingErrors) {
      const msg =
        model.messages?.[0]?.text ||
        model.messages?.[0]?.subText ||
        'CX response reported an error'
      throw new ParserError(msg)
    }
    if (!Array.isArray(model.availabilities?.upsell?.bounds)) {
      const hasWarning = model.messages?.some(
        (m) => m.type === 'WARNING' || m.code === '5003'
      )
      if (hasWarning) {
        return false
      }
      throw new ParserError('Unexpected CX response structure: missing availabilities bounds')
    }
    return true
  }

  private buildLocationMap(pageBom: CxPageBom): Map<string, string> {
    const map = new Map<string, string>()
    const classDict = pageBom.dictionaries?.classNameDictionary
    const values = pageBom.dictionaries?.values
    if (!classDict || !values) {
      return map
    }

    const locKey = Object.entries(classDict).find(([, name]) => name === 'CXLocation')?.[0]
    if (!locKey || !values[locKey]) {
      return map
    }

    const dict = values[locKey]
    for (const entry of Object.values(dict)) {
      if (entry.type === 'A' && entry.dictionaryKey && entry.code) {
        map.set(entry.dictionaryKey, entry.code.toUpperCase())
      }
    }
    for (const entry of Object.values(dict)) {
      if (entry.type === 'T' && entry.dictionaryKey && entry.parent) {
        const parent = dict[entry.parent]
        if (parent?.code) {
          map.set(entry.dictionaryKey, parent.code.toUpperCase())
        }
      }
    }
    return map
  }

  private resolveAirportCode(rawKey: string, locationMap: Map<string, string>): string {
    const mapped = locationMap.get(rawKey)
    if (mapped && validAirportCode(mapped)) {
      return mapped
    }
    const trimmed = rawKey.trim().toUpperCase()
    if (validAirportCode(trimmed)) {
      return trimmed
    }
    const prefixMatch = /^(?:A|C|T[A-Z0-9]*)_([A-Z0-9]{3})$/.exec(trimmed)
    if (prefixMatch && validAirportCode(prefixMatch[1])) {
      return prefixMatch[1]
    }
    throw new ParserError(`Unable to resolve CX location key to IATA code: ${rawKey}`)
  }

  private resolveAircraft(equipment?: string): string | null {
    if (!equipment) return null
    const info = getAircraft(equipment)
    return info?.icao ?? equipment.trim().toUpperCase()
  }

  private buildSegments(
    rawSegments: CxSegmentEntry[],
    locationMap: Map<string, string>
  ): Segment[] {
    return rawSegments.map((seg) => {
      const fid = seg.flightIdentifier
      const airline = fid.marketingAirline.trim().toUpperCase()
      const flightNum = String(fid.flightNumber).trim()
      const fromCity = this.resolveAirportCode(seg.originLocation, locationMap)
      const toCity = this.resolveAirportCode(seg.destinationLocation, locationMap)

      const depDt = DateTime.fromMillis(fid.originDate, { zone: 'utc' })
      const arrDt = DateTime.fromMillis(seg.destinationDate, { zone: 'utc' })
      if (!depDt.isValid || !arrDt.isValid) {
        throw new ParserError(`Invalid CX segment timestamps on ${airline}${flightNum}`)
      }

      const depDate = depDt.toISODate()!
      const arrDate = arrDt.toISODate()!
      const stops = seg.numberOfStops !== undefined ? Number(seg.numberOfStops) : 0

      return new Segment({
        airline,
        flight: `${airline}${flightNum}`,
        aircraft: this.resolveAircraft(seg.equipment),
        fromCity,
        toCity,
        date: depDate,
        departure: depDt.toFormat('HH:mm'),
        arrival: arrDt.toFormat('HH:mm'),
        stops: Number.isFinite(stops) ? stops : 0,
        lagDays: daysBetween(depDate, arrDate)
      })
    })
  }

  private parseFareFamily(fareFamily: string): { cabin: Cabin; tierSuffix: string } | null {
    const upper = fareFamily.trim().toUpperCase()
    const match = /^(ECO|PEY|BUS|FIR)(STD|PT1|PT2A|PT2)$/.exec(upper)
    if (!match) return null
    const cabin = FARE_FAMILY_CABIN_MAP[match[1]]
    const tierSuffix = TIER_SUFFIX_MAP[match[2]]
    if (!cabin || !tierSuffix) return null
    return { cabin, tierSuffix }
  }

  private extractRecommendationFees(reco: CxUpsellRecommendation | undefined): string | null {
    const price = reco?.recommendationPrice
    if (!price) return null

    const adt = price.pricePerTravellerTypes?.ADT
    const perPaxCash = adt?.priceForOneTravellerOfThisType?.totalTaxes?.cashAmount
    if (perPaxCash && typeof perPaxCash.amount === 'number' && perPaxCash.amount >= 0 && perPaxCash.currency) {
      if (perPaxCash.amount === 0) return null
      return `${perPaxCash.amount} ${perPaxCash.currency.trim().toUpperCase()}`
    }

    const totalCash = price.price?.totalTaxes?.cashAmount
    if (totalCash && typeof totalCash.amount === 'number' && totalCash.amount > 0 && totalCash.currency) {
      const paxCount =
        typeof adt?.quantity === 'number' && adt.quantity > 0
          ? adt.quantity
          : this.query.quantity
      const perPax = paxCount > 1 ? Math.round((totalCash.amount / paxCount) * 100) / 100 : totalCash.amount
      return `${perPax} ${totalCash.currency.trim().toUpperCase()}`
    }

    return null
  }

  private lookupMiles(
    cabin: Cabin,
    tierSuffix: string,
    segCount: number,
    milesInfo?: Record<string, number>,
    flightIdString?: string,
    boundIndex?: number,
    flightIndex?: number,
    milesInfoMap?: Record<string, string>,
    flightEntryId?: string | number
  ): number | null {
    if (!milesInfo) return null
    const targetCabinToken = MILES_CABIN_MAP[cabin]
    const targetTierToken = Object.entries(TIER_SUFFIX_MAP).find(([, s]) => s === tierSuffix)?.[0]

    // 1. Check milesInfoMap ("routeKey": "0_2,0_1,0_0")
    if (milesInfoMap && boundIndex !== undefined && flightIndex !== undefined) {
      const targetIndices = new Set<string>([`${boundIndex}_${flightIndex}`])
      if (flightEntryId !== undefined) {
        targetIndices.add(`${boundIndex}_${flightEntryId}`)
      }
      for (const [routeKey, indexList] of Object.entries(milesInfoMap)) {
        const indices = indexList.split(',').map((s) => s.trim())
        if (!indices.some((idx) => targetIndices.has(idx))) continue
        const matchesCabin =
          routeKey.includes(`_${targetCabinToken}`) || routeKey.includes(`:${targetCabinToken}`)
        const matchesTier = !targetTierToken || routeKey.includes(`_${targetTierToken}_`)
        if (matchesCabin && matchesTier) {
          const val = milesInfo[routeKey]
          if (typeof val === 'number' && val > 0) {
            return val
          }
        }
      }
    }

    // 2. Check flightIdString (1-seg prefix_CABIN and multi-seg prefix_CABIN:CABIN:...)
    if (flightIdString) {
      const parts = flightIdString.split('_')
      if (parts.length >= 2) {
        const basePrefix = parts.slice(0, -1).join('_')
        const singleKey = `${basePrefix}_${targetCabinToken}`
        if (typeof milesInfo[singleKey] === 'number' && milesInfo[singleKey] > 0) {
          return milesInfo[singleKey]
        }
        if (segCount > 1) {
          const multiSuffix = Array(segCount).fill(targetCabinToken).join(':')
          const multiKey = `${basePrefix}_${multiSuffix}`
          if (typeof milesInfo[multiKey] === 'number' && milesInfo[multiKey] > 0) {
            return milesInfo[multiKey]
          }
        }
        // Also support 2-part suffix like HKG:TPE:NRT_CX:CX_STD_ECO:ECO
        const twoPartKey = `${basePrefix}_${targetCabinToken}:${targetCabinToken}`
        if (typeof milesInfo[twoPartKey] === 'number' && milesInfo[twoPartKey] > 0) {
          return milesInfo[twoPartKey]
        }
      }
    }

    return null
  }

  private parseCalendarBounds(
    bounds: CxBoundEntry[],
    associations: Record<string, CxUpsellAssociation | undefined>,
    recommendations: Record<string, CxUpsellRecommendation | undefined>,
    locationMap: Map<string, string>,
    milesInfo?: Record<string, number>,
    milesInfoMap?: Record<string, string>
  ): Flight[] {
    // Map boundIndex -> flightIndex -> deduped Map<fareFamily, CalendarAwardCandidate>
    const perBoundCandidates = new Map<number, Map<number, Map<string, CalendarAwardCandidate>>>()

    const resolveFlightIndex = (boundIndex: number, flightId: string | number): number => {
      const flights = bounds[boundIndex]?.flights ?? []
      const byId = flights.findIndex(
        (f) =>
          (f.flightId !== undefined && String(f.flightId) === String(flightId)) ||
          (f.id !== undefined && String(f.id) === String(flightId))
      )
      if (byId >= 0) return byId
      const numeric = Number(flightId)
      if (Number.isInteger(numeric) && numeric >= 0 && numeric < flights.length) {
        return numeric
      }
      return -1
    }

    for (const assoc of Object.values(associations)) {
      if (!assoc || !Array.isArray(assoc.boundAssociations)) continue
      const reco =
        assoc.recoId !== undefined
          ? recommendations[String(assoc.recoId)]
          : undefined
      const fees = this.extractRecommendationFees(reco)

      assoc.boundAssociations.forEach((ba, boundIndex) => {
        if (!ba.fareFamily || ba.flightId === undefined) return
        const parsedFamily = this.parseFareFamily(ba.fareFamily)
        if (!parsedFamily) return

        const flightIndex = resolveFlightIndex(boundIndex, ba.flightId)
        if (flightIndex < 0) return

        const segRBDs = reco?.rbdsPerBound?.[boundIndex]?.segmentRBDs
        const waitlisted = segRBDs
          ? Object.values(segRBDs).some((seg) => seg?.isWaitlisted === true)
          : false

        const lsa = typeof ba.lsa === 'number' && ba.lsa > 0 ? ba.lsa : 0
        if (lsa === 0 && !waitlisted) return

        const quantity = lsa > 0 ? lsa : this.query.quantity
        const key = ba.fareFamily.trim().toUpperCase()

        let boundMap = perBoundCandidates.get(boundIndex)
        if (!boundMap) {
          boundMap = new Map()
          perBoundCandidates.set(boundIndex, boundMap)
        }
        let flightMap = boundMap.get(flightIndex)
        if (!flightMap) {
          flightMap = new Map()
          boundMap.set(flightIndex, flightMap)
        }

        const existing = flightMap.get(key)
        if (
          !existing ||
          (existing.waitlisted && !waitlisted) ||
          (existing.waitlisted === waitlisted && quantity > existing.quantity)
        ) {
          flightMap.set(key, {
            cabin: parsedFamily.cabin,
            tierSuffix: parsedFamily.tierSuffix,
            quantity,
            waitlisted,
            fees,
            fareFamily: key
          })
        }
      })
    }

    const flightsOut: Flight[] = []

    bounds.forEach((bound, boundIndex) => {
      const boundCandidates = perBoundCandidates.get(boundIndex)
      if (!boundCandidates) return

      const rawFlights = bound.flights ?? []
      rawFlights.forEach((entry, flightIndex) => {
        if (entry.bookable === false) return
        const candidateMap = boundCandidates.get(flightIndex)
        if (!candidateMap || candidateMap.size === 0) return

        const rawSegments = entry.segments
        if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
          throw new ParserError('CX flight entry is missing segments')
        }

        const segments = this.buildSegments(rawSegments, locationMap)
        const partner = this.isPartner(segments)

        const sortedCandidates = [...candidateMap.values()].sort(
          (a, b) =>
            CABIN_DISPLAY_ORDER.indexOf(a.cabin) - CABIN_DISPLAY_ORDER.indexOf(b.cabin)
        )

        const awards: Award[] = []
        for (const cand of sortedCandidates) {
          if (cand.waitlisted && partner) continue

          const fare = this.config.fares.find(
            (f) => f.cabin === cand.cabin && f.code.endsWith(cand.tierSuffix)
          )
          if (!fare) {
            throw new ParserError(
              `Missing CX fare definition for ${cand.cabin} / tier ${cand.tierSuffix}`
            )
          }

          const mileageCost = this.lookupMiles(
            cand.cabin,
            cand.tierSuffix,
            segments.length,
            milesInfo,
            entry.flightIdString,
            boundIndex,
            flightIndex,
            milesInfoMap,
            entry.id ?? entry.flightId
          )

          const pricingBasis: 'per_passenger' | null =
            mileageCost !== null || cand.fees !== null ? 'per_passenger' : null

          awards.push(
            new Award(
              {
                engine: this.id,
                partner,
                fare,
                cabins: Array(segments.length).fill(cand.cabin),
                quantity: cand.quantity,
                requestedPassengers: this.query.quantity,
                exact: !cand.waitlisted,
                waitlisted: cand.waitlisted,
                mileageCost,
                fees: cand.fees,
                pricingBasis
              },
              null,
              this.config
            )
          )
        }

        if (awards.length > 0) {
          flightsOut.push(new Flight(segments, awards))
        }
      })
    })

    return flightsOut
  }

  private parseFlightEntry(
    entry: CxFlightEntry,
    locationMap: Map<string, string>,
    milesInfo?: Record<string, number>
  ): Flight | null {
    if (entry.bookable === false) {
      return null
    }
    const rawSegments = entry.segments
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
      throw new ParserError('CX flight entry is missing segments')
    }

    const segments = this.buildSegments(rawSegments, locationMap)

    const partner = this.isPartner(segments)
    const tierSuffix = this.resolveTierSuffix(entry.flightIdString)
    const availability = this.computeCabinAvailability(rawSegments, partner)

    if (availability.size === 0) {
      return null
    }

    const awards: Award[] = []
    for (const cabin of CABIN_DISPLAY_ORDER) {
      const avail = availability.get(cabin)
      if (!avail) continue

      const fare = this.config.fares.find(
        (f) => f.cabin === cabin && f.code.endsWith(tierSuffix)
      )
      if (!fare) {
        throw new ParserError(`Missing CX fare definition for ${cabin} / tier ${tierSuffix}`)
      }

      const mileageCost = this.lookupMiles(
        cabin,
        tierSuffix,
        segments.length,
        milesInfo,
        entry.flightIdString
      )
      const pricingBasis: 'per_passenger' | null = mileageCost !== null ? 'per_passenger' : null

      awards.push(
        new Award(
          {
            engine: this.id,
            partner,
            fare,
            cabins: Array(segments.length).fill(cabin),
            quantity: avail.quantity,
            requestedPassengers: this.query.quantity,
            exact: avail.exact,
            waitlisted: avail.waitlisted,
            mileageCost,
            fees: null,
            pricingBasis
          },
          null,
          this.config
        )
      )
    }

    return new Flight(segments, awards)
  }

  private resolveTierSuffix(flightIdString?: string): string {
    if (!flightIdString) return 'S'
    const parts = flightIdString.split('_')
    if (parts.length < 3) return 'S'
    const tierToken = parts[parts.length - 2]
    const mapped = TIER_SUFFIX_MAP[tierToken]
    if (!mapped) {
      throw new ParserError(`Unrecognized CX tier token "${tierToken}" in ${flightIdString}`)
    }
    return mapped
  }

  private normalizeSegmentCabinStatus(rawStatus: unknown): NormalizedSegStatus {
    if (rawStatus === undefined || rawStatus === null) {
      return { kind: 'missing' }
    }
    if (typeof rawStatus === 'number') {
      if (Number.isInteger(rawStatus) && rawStatus > 0) {
        return { kind: 'open', seats: rawStatus }
      }
      if (rawStatus === 0) {
        return { kind: 'unavailable' }
      }
      throw new ParserError(`Invalid CX numeric cabin status: ${rawStatus}`)
    }
    if (typeof rawStatus !== 'string') {
      throw new ParserError(`Invalid CX cabin status type: ${typeof rawStatus}`)
    }
    const trimmed = rawStatus.trim().toUpperCase()
    if (trimmed === '' || trimmed === 'N' || trimmed === 'X' || trimmed === 'C' || trimmed === '0') {
      return { kind: 'unavailable' }
    }
    if (trimmed === 'L') {
      return { kind: 'waitlisted' }
    }
    if (/^[1-9]\d*$/.test(trimmed)) {
      return { kind: 'open', seats: Number(trimmed) }
    }
    throw new ParserError(`Unrecognized CX cabin status: "${rawStatus}"`)
  }

  private computeSegmentCabinMap(
    segment: CxSegmentEntry
  ): Map<Cabin, NormalizedSegStatus> {
    const rawCabins = segment.cabins ?? {}
    const perCabin = new Map<Cabin, NormalizedSegStatus>()

    for (const [key, entry] of Object.entries(rawCabins)) {
      const code = (entry?.code ?? key).trim().toUpperCase()
      const cabin = CABIN_CODE_MAP[code]
      if (!cabin) {
        throw new ParserError(`Unrecognized CX cabin code: "${code}"`)
      }
      const status = this.normalizeSegmentCabinStatus(entry?.status)
      const prev = perCabin.get(cabin)
      if (!prev) {
        perCabin.set(cabin, status)
      } else {
        // Combine E and R economy buckets without summing seats across buckets
        perCabin.set(cabin, this.combineSameCabinBuckets(prev, status))
      }
    }

    return perCabin
  }

  private combineSameCabinBuckets(
    a: NormalizedSegStatus,
    b: NormalizedSegStatus
  ): NormalizedSegStatus {
    if (a.kind === 'open' && b.kind === 'open') {
      return { kind: 'open', seats: Math.max(a.seats, b.seats) }
    }
    if (a.kind === 'open') return a
    if (b.kind === 'open') return b
    if (a.kind === 'waitlisted' || b.kind === 'waitlisted') {
      return { kind: 'waitlisted' }
    }
    if (a.kind === 'unavailable' || b.kind === 'unavailable') {
      return { kind: 'unavailable' }
    }
    return { kind: 'missing' }
  }

  private computeCabinAvailability(
    segments: CxSegmentEntry[],
    partner: boolean
  ): Map<Cabin, { quantity: number; exact: boolean; waitlisted: boolean }> {
    const segMaps = segments.map((seg) => this.computeSegmentCabinMap(seg))
    const result = new Map<
      Cabin,
      { quantity: number; exact: boolean; waitlisted: boolean }
    >()

    for (const cabin of CABIN_DISPLAY_ORDER) {
      const statuses = segMaps.map((m) => m.get(cabin) ?? { kind: 'missing' as const })

      // Must be present and not unavailable on every segment
      if (statuses.some((s) => s.kind === 'missing' || s.kind === 'unavailable')) {
        continue
      }

      if (statuses.some((s) => s.kind === 'waitlisted')) {
        // Waitlisted flights with a partner segment are not bookable on CX
        if (partner) {
          continue
        }
        result.set(cabin, {
          quantity: this.query.quantity,
          exact: false,
          waitlisted: true
        })
        continue
      }

      const seats = statuses.map((s) => (s as { kind: 'open'; seats: number }).seats)
      result.set(cabin, {
        quantity: Math.min(...seats),
        exact: true,
        waitlisted: false
      })
    }

    return result
  }
}
