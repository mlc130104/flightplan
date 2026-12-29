import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { z } from 'zod'

import { expandMultiAirportFilterCodes } from '../data/metros.js'
import type { FlightplanDb } from '../db/repository.js'
import type {
  AwardWithSegments,
  Cabin,
  OfferRow,
  PricingBasis,
  RequestRow,
  ScratchpadItemRow,
  ScratchpadRole,
  SegmentRow
} from '../types.js'
import { DEFAULT_EXPORT_SETTINGS, type ExportFormat } from './defaults.js'

export const FLIGHTPLAN_BUNDLE_SCHEMA = 'flightplan-bundle/v1' as const

export interface ExportTransferOptions {
  format?: ExportFormat
  engines?: string[]
  fromCities?: string[]
  toCities?: string[]
  startDate?: string
  endDate?: string
  cabins?: Cabin[]
  includeWaitlisted?: boolean
  includeScratchpad?: boolean
  gzip?: boolean
  exportedAt?: string
}

export interface BundleRequestRecord {
  refKey: string
  engine: string
  accountScope: string
  partners: boolean
  fromCity: string
  toCity: string
  departDate: string
  returnDate: string | null
  cabin: Cabin | null
  quantity: number
  source: 'search' | 'import' | 'seed'
  status: 'pending' | 'success' | 'failed'
  capturedAt: string
  parsedAt: string | null
  parserVersion: string | null
  contentHash: string
  offerCount: number
}

export interface BundleSegmentRecord {
  position: number
  airline: string
  flight: string
  aircraft: string | null
  fromCity: string
  toCity: string
  date: string
  departure: string
  arrival: string
  duration: number | null
  nextConnection: number | null
  cabin: Cabin | null
  stops: number
  lagDays: number
  bookingCode: string | null
}

export interface BundleOfferRecord {
  legDirection: 'outbound' | 'inbound'
  fareCode: string
  fareName: string
  saver: boolean
  cabin: Cabin
  segmentCabins: Cabin[]
  longestCabin: Cabin | null
  mixed: boolean
  status: 'open' | 'waitlisted'
  requestedPassengers: number
  seatsKnown: number | null
  seatsExact: boolean
  mileage: number | null
  cashAmount: number | null
  cashCurrency: string | null
  fees: string | null
  pricingBasis: PricingBasis | null
  isConfirmedPair: boolean
}

export interface BundleAwardRecord {
  requestRefKey: string | null
  engine: string
  partner: boolean
  fromCity: string
  toCity: string
  date: string
  cabin: Cabin
  longestCabin: Cabin | null
  mixed: boolean
  duration: number | null
  stops: number
  quantity: number
  mileage: number | null
  fees: string | null
  fares: string
  itineraryKey: string | null
  legDirection: 'outbound' | 'inbound'
  capturedAt: string | null
  segments: BundleSegmentRecord[]
  offers: BundleOfferRecord[]
}

export interface BundleScratchpadRecord {
  pinKey: string
  role: ScratchpadRole
  engine: string
  cabin: Cabin
  flightDate: string
  fromCity: string
  toCity: string
  departure: string
  arrival: string
  duration: number | null
  stops: number
  totalLagDays: number
  flightDesignators: string
  carrierLabel: string
  aircraftLabel: string | null
  physicalFlightKey: string
  snapshotMileage: number | null
  snapshotFees: string | null
  snapshotCashAmount: number | null
  snapshotCashCurrency: string | null
  snapshotSeatsKnown: number | null
  snapshotSeatsExact: boolean
  snapshotStatus: 'open' | 'waitlisted'
  snapshotMixed: boolean
  snapshotLongestCabin: Cabin | null
  pinnedCapturedAt: string | null
}

export interface FlightplanBundleV1 {
  schema: typeof FLIGHTPLAN_BUNDLE_SCHEMA
  exportedAt: string
  filters: {
    engines: string[]
    fromCities: string[]
    toCities: string[]
    startDate: string | null
    endDate: string | null
    cabins: Cabin[]
    includeWaitlisted: boolean
    includeScratchpad: boolean
  }
  requests: BundleRequestRecord[]
  awards: BundleAwardRecord[]
  scratchpad: BundleScratchpadRecord[]
}

export interface SerializedExportTransfer {
  format: ExportFormat
  gzip: boolean
  contentType: string
  filename: string
  buffer: Buffer
  stats: {
    requests: number
    awards: number
    offers: number
    scratchpad: number
  }
}

export interface ImportBundleResult {
  schema: typeof FLIGHTPLAN_BUNDLE_SCHEMA
  importedRequests: number
  skippedRequests: number
  awardsSaved: number
  offersSaved: number
  scratchpadUpserted: number
}

const cabinEnum = z.enum(['first', 'business', 'premium', 'economy'])
const VALID_CABINS = new Set<string>(['first', 'business', 'premium', 'economy'])

function asValidCabin(value: string | null | undefined): Cabin | null {
  if (!value) return null
  const lower = value.trim().toLowerCase()
  return VALID_CABINS.has(lower) ? (lower as Cabin) : null
}

const bundleRequestSchema = z.object({
  refKey: z.string().trim().min(1).max(160),
  engine: z.string().trim().min(2).max(8),
  accountScope: z.string().trim().min(1).max(64).default('imported'),
  partners: z.boolean().default(true),
  fromCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  toCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  departDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  returnDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  cabin: cabinEnum.nullable().optional(),
  quantity: z.number().int().min(1).max(9).default(1),
  source: z.enum(['search', 'import', 'seed']).default('import'),
  status: z.enum(['pending', 'success', 'failed']).default('success'),
  capturedAt: z.string().trim().min(1),
  parsedAt: z.string().trim().nullable().optional(),
  parserVersion: z.string().trim().nullable().optional(),
  contentHash: z.string().trim().min(8).max(128),
  offerCount: z.number().int().min(0).default(0)
})

const bundleSegmentSchema = z.object({
  position: z.number().int().min(0),
  airline: z.string().trim().min(2).max(4),
  flight: z.string().trim().min(2).max(16),
  aircraft: z.string().trim().nullable().optional(),
  fromCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  toCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  departure: z.string().trim().min(1).max(16),
  arrival: z.string().trim().min(1).max(16),
  duration: z.number().int().nullable().optional(),
  nextConnection: z.number().int().nullable().optional(),
  cabin: cabinEnum.nullable().optional(),
  stops: z.number().int().min(0).default(0),
  lagDays: z.number().int().default(0),
  bookingCode: z.string().trim().nullable().optional()
})

const bundleOfferSchema = z.object({
  legDirection: z.enum(['outbound', 'inbound']).default('outbound'),
  fareCode: z.string().trim().min(1).max(16),
  fareName: z.string().trim().min(1).max(80),
  saver: z.boolean().default(true),
  cabin: cabinEnum,
  segmentCabins: z.array(cabinEnum).min(1),
  longestCabin: cabinEnum.nullable().optional(),
  mixed: z.boolean().default(false),
  status: z.enum(['open', 'waitlisted']).default('open'),
  requestedPassengers: z.number().int().min(1).max(9).default(1),
  seatsKnown: z.number().int().min(0).nullable().optional(),
  seatsExact: z.boolean().default(false),
  mileage: z.number().int().min(0).nullable().optional(),
  cashAmount: z.number().min(0).nullable().optional(),
  cashCurrency: z.string().trim().max(8).nullable().optional(),
  fees: z.string().trim().max(64).nullable().optional(),
  pricingBasis: z.enum(['per_passenger', 'total_party', 'oneway', 'roundtrip']).nullable().optional(),
  isConfirmedPair: z.boolean().default(false)
})

const bundleAwardSchema = z.object({
  requestRefKey: z.string().trim().nullable().optional(),
  engine: z.string().trim().min(2).max(8),
  partner: z.boolean(),
  fromCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  toCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  cabin: cabinEnum,
  longestCabin: cabinEnum.nullable().optional(),
  mixed: z.boolean().default(false),
  duration: z.number().int().nullable().optional(),
  stops: z.number().int().min(0).default(0),
  quantity: z.number().int().min(1).max(9).default(1),
  mileage: z.number().int().min(0).nullable().optional(),
  fees: z.string().trim().nullable().optional(),
  fares: z.string().trim().default(''),
  itineraryKey: z.string().trim().nullable().optional(),
  legDirection: z.enum(['outbound', 'inbound']).default('outbound'),
  capturedAt: z.string().trim().nullable().optional(),
  segments: z.array(bundleSegmentSchema).min(1),
  offers: z.array(bundleOfferSchema)
})

const bundleScratchpadSchema = z.object({
  pinKey: z.string().trim().min(3).max(240),
  role: z.enum(['primary', 'backup']).default('primary'),
  engine: z.string().trim().min(2).max(8),
  cabin: cabinEnum,
  flightDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  fromCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  toCity: z.string().trim().regex(/^[A-Za-z0-9]{3}$/),
  departure: z.string().trim().min(1).max(16),
  arrival: z.string().trim().min(1).max(16),
  duration: z.number().int().nullable().optional(),
  stops: z.number().int().min(0).default(0),
  totalLagDays: z.number().int().default(0),
  flightDesignators: z.string().trim().min(1).max(120),
  carrierLabel: z.string().trim().min(1).max(160),
  aircraftLabel: z.string().trim().nullable().optional(),
  physicalFlightKey: z.string().trim().min(3).max(240),
  snapshotMileage: z.number().int().min(0).nullable().optional(),
  snapshotFees: z.string().trim().nullable().optional(),
  snapshotCashAmount: z.number().min(0).nullable().optional(),
  snapshotCashCurrency: z.string().trim().nullable().optional(),
  snapshotSeatsKnown: z.number().int().min(0).nullable().optional(),
  snapshotSeatsExact: z.boolean().default(false),
  snapshotStatus: z.enum(['open', 'waitlisted']).default('open'),
  snapshotMixed: z.boolean().default(false),
  snapshotLongestCabin: cabinEnum.nullable().optional(),
  pinnedCapturedAt: z.string().trim().nullable().optional()
})

const flightplanBundleV1Schema = z.object({
  schema: z.literal(FLIGHTPLAN_BUNDLE_SCHEMA),
  exportedAt: z.string().trim().optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  requests: z.array(bundleRequestSchema).default([]),
  awards: z.array(bundleAwardSchema).default([]),
  scratchpad: z.array(bundleScratchpadSchema).default([])
})

export function isFlightplanBundlePayload(raw: unknown): boolean {
  return (
    Boolean(raw) &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as { schema?: unknown }).schema === FLIGHTPLAN_BUNDLE_SCHEMA
  )
}

function normalizeUpperCodes(codes?: readonly string[]): string[] {
  if (!codes || codes.length === 0) return []
  return [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))].sort()
}

function queryFilteredAwardsForExport(
  db: FlightplanDb,
  options: ExportTransferOptions
): {
  awards: AwardWithSegments[]
  requestsById: Map<number, RequestRow>
  normalized: {
    engines: string[]
    fromCities: string[]
    toCities: string[]
    startDate: string | null
    endDate: string | null
    cabins: Cabin[]
    includeWaitlisted: boolean
    includeScratchpad: boolean
  }
} {
  const engines = normalizeUpperCodes(options.engines)
  const fromCities = normalizeUpperCodes(options.fromCities)
  const toCities = normalizeUpperCodes(options.toCities)
  const cabins = options.cabins && options.cabins.length > 0 ? [...new Set(options.cabins)] : []
  const includeWaitlisted = options.includeWaitlisted ?? DEFAULT_EXPORT_SETTINGS.includeWaitlisted
  const includeScratchpad = options.includeScratchpad ?? DEFAULT_EXPORT_SETTINGS.includeScratchpad
  const startDate = options.startDate?.trim() || null
  const endDate = options.endDate?.trim() || null

  const clauses: string[] = ['(a.requestId IS NULL OR r.isLatestSuccess = 1)']
  const params: Array<string | number> = []

  if (engines.length > 0) {
    clauses.push(`a.engine IN (${engines.map(() => '?').join(', ')})`)
    params.push(...engines)
  }
  if (fromCities.length > 0) {
    const expandedFrom = expandMultiAirportFilterCodes(fromCities)
    clauses.push(`a.fromCity IN (${expandedFrom.map(() => '?').join(', ')})`)
    params.push(...expandedFrom)
  }
  if (toCities.length > 0) {
    const expandedTo = expandMultiAirportFilterCodes(toCities)
    clauses.push(`a.toCity IN (${expandedTo.map(() => '?').join(', ')})`)
    params.push(...expandedTo)
  }
  if (startDate) {
    clauses.push('a.date >= ?')
    params.push(startDate)
  }
  if (endDate) {
    clauses.push('a.date <= ?')
    params.push(endDate)
  }

  const rawAwards = db.raw
    .prepare(
      `SELECT a.*
       FROM awards a
       LEFT JOIN requests r ON a.requestId = r.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.date ASC, a.engine ASC, a.fromCity ASC, a.toCity ASC, a.id ASC`
    )
    .all(...params) as unknown as Array<AwardWithSegments & { id: number }>

  const awardIds = rawAwards.map((a) => a.id)
  const segsByAward = new Map<number, SegmentRow[]>()
  const offersByAward = new Map<number, OfferRow[]>()

  const CHUNK = 400
  for (let i = 0; i < awardIds.length; i += CHUNK) {
    const slice = awardIds.slice(i, i + CHUNK)
    const placeholders = slice.map(() => '?').join(', ')
    const segRows = db.raw
      .prepare(
        `SELECT * FROM segments WHERE awardId IN (${placeholders}) ORDER BY awardId ASC, position ASC, id ASC`
      )
      .all(...slice) as unknown as SegmentRow[]
    for (const s of segRows) {
      const list = segsByAward.get(s.awardId) ?? []
      list.push(s)
      segsByAward.set(s.awardId, list)
    }

    const offerRows = db.raw
      .prepare(
        `SELECT * FROM offers WHERE awardId IN (${placeholders}) ORDER BY awardId ASC, id ASC`
      )
      .all(...slice) as unknown as Array<Omit<OfferRow, 'segmentCabins'> & { segmentCabins: string }>
    for (const rawOffer of offerRows) {
      let parsedSegCabins: Cabin[] = [rawOffer.cabin]
      try {
        const parsed = JSON.parse(rawOffer.segmentCabins)
        if (Array.isArray(parsed) && parsed.length > 0) {
          parsedSegCabins = parsed as Cabin[]
        }
      } catch {
        // fallback to offer cabin
      }
      const hydrated: OfferRow = {
        ...rawOffer,
        segmentCabins: parsedSegCabins
      }
      const list = offersByAward.get(rawOffer.awardId) ?? []
      list.push(hydrated)
      offersByAward.set(rawOffer.awardId, list)
    }
  }

  const cabinSet = cabins.length > 0 ? new Set<Cabin>(cabins) : null
  const hydratedAwards: AwardWithSegments[] = []
  const reqIdSet = new Set<number>()

  for (const row of rawAwards) {
    const segments = segsByAward.get(row.id) ?? []
    if (segments.length === 0) continue

    const allOffers = offersByAward.get(row.id) ?? []
    const filteredOffers = allOffers.filter((o) => {
      if (!includeWaitlisted && o.status === 'waitlisted') return false
      if (cabinSet && !cabinSet.has(o.cabin)) return false
      return true
    })

    if (allOffers.length > 0 && filteredOffers.length === 0) {
      continue
    }
    if (allOffers.length === 0 && cabinSet && !cabinSet.has(row.cabin)) {
      continue
    }

    if (row.requestId !== null) {
      reqIdSet.add(row.requestId)
    }

    hydratedAwards.push({
      ...row,
      segments,
      offers: filteredOffers
    })
  }

  const requestsById = new Map<number, RequestRow>()
  const reqIds = [...reqIdSet].sort((a, b) => a - b)
  for (let i = 0; i < reqIds.length; i += CHUNK) {
    const slice = reqIds.slice(i, i + CHUNK)
    const placeholders = slice.map(() => '?').join(', ')
    const reqRows = db.raw
      .prepare(`SELECT * FROM requests WHERE id IN (${placeholders}) ORDER BY id ASC`)
      .all(...slice) as unknown as RequestRow[]
    for (const req of reqRows) {
      requestsById.set(req.id, req)
    }
  }

  return {
    awards: hydratedAwards,
    requestsById,
    normalized: {
      engines,
      fromCities,
      toCities,
      startDate,
      endDate,
      cabins,
      includeWaitlisted,
      includeScratchpad
    }
  }
}

function deterministicRequestHash(req: RequestRow, awardCount: number): string {
  if (req.contentHash && req.contentHash.trim().length >= 8) {
    return req.contentHash.trim()
  }
  const basis = [
    req.engine.toUpperCase(),
    req.fromCity.toUpperCase(),
    req.toCity.toUpperCase(),
    req.departDate,
    req.returnDate ?? '',
    req.cabin ?? '',
    String(req.quantity),
    String(req.partners),
    req.capturedAt,
    String(awardCount)
  ].join('|')
  return crypto.createHash('sha256').update(basis).digest('hex')
}

export function exportBundle(
  db: FlightplanDb,
  options: ExportTransferOptions = {}
): FlightplanBundleV1 {
  const { awards, requestsById, normalized } = queryFilteredAwardsForExport(db, options)

  const awardCountByReq = new Map<number, number>()
  for (const a of awards) {
    if (a.requestId !== null) {
      awardCountByReq.set(a.requestId, (awardCountByReq.get(a.requestId) ?? 0) + 1)
    }
  }

  const refKeyByReqId = new Map<number, string>()
  const bundleRequests: BundleRequestRecord[] = []

  const sortedReqs = [...requestsById.values()].sort((a, b) => {
    const keyA = `${a.engine}|${a.fromCity}|${a.toCity}|${a.departDate}|${a.capturedAt}|${a.id}`
    const keyB = `${b.engine}|${b.fromCity}|${b.toCity}|${b.departDate}|${b.capturedAt}|${b.id}`
    return keyA.localeCompare(keyB)
  })

  sortedReqs.forEach((req, idx) => {
    const refKey = `req_${idx + 1}`
    refKeyByReqId.set(req.id, refKey)
    bundleRequests.push({
      refKey,
      engine: req.engine.toUpperCase(),
      // Avoid exporting custom local profile names if any; normalize cleanly
      accountScope: req.accountScope === 'default' || req.accountScope === 'imported'
        ? req.accountScope
        : 'imported',
      partners: Boolean(req.partners),
      fromCity: req.fromCity.toUpperCase(),
      toCity: req.toCity.toUpperCase(),
      departDate: req.departDate,
      returnDate: req.returnDate ?? null,
      cabin: asValidCabin(req.cabin),
      quantity: req.quantity,
      source: req.source,
      status: req.status,
      capturedAt: req.capturedAt,
      parsedAt: req.parsedAt ?? null,
      parserVersion: req.parserVersion ?? null,
      contentHash: deterministicRequestHash(req, awardCountByReq.get(req.id) ?? 0),
      offerCount: req.offerCount
    })
  })

  const bundleAwards: BundleAwardRecord[] = awards.map((a) => ({
    requestRefKey: a.requestId !== null ? (refKeyByReqId.get(a.requestId) ?? null) : null,
    engine: a.engine.toUpperCase(),
    partner: Boolean(a.partner),
    fromCity: a.fromCity.toUpperCase(),
    toCity: a.toCity.toUpperCase(),
    date: a.date,
    cabin: a.cabin,
    longestCabin: a.longestCabin ?? null,
    mixed: Boolean(a.mixed),
    duration: a.duration ?? null,
    stops: a.stops,
    quantity: a.quantity,
    mileage: a.mileage ?? null,
    fees: a.fees ?? null,
    fares: a.fares,
    itineraryKey: a.itineraryKey ?? null,
    legDirection: a.legDirection,
    capturedAt: a.capturedAt ?? null,
    segments: a.segments.map((s) => ({
      position: s.position,
      airline: s.airline.toUpperCase(),
      flight: s.flight.toUpperCase(),
      aircraft: s.aircraft ?? null,
      fromCity: s.fromCity.toUpperCase(),
      toCity: s.toCity.toUpperCase(),
      date: s.date,
      departure: s.departure,
      arrival: s.arrival,
      duration: s.duration ?? null,
      nextConnection: s.nextConnection ?? null,
      cabin: asValidCabin(s.cabin),
      stops: s.stops,
      lagDays: s.lagDays,
      bookingCode: s.bookingCode ?? null
    })),
    offers: a.offers.map((o) => ({
      legDirection: o.legDirection,
      fareCode: o.fareCode,
      fareName: o.fareName,
      saver: Boolean(o.saver),
      cabin: o.cabin,
      segmentCabins: o.segmentCabins,
      longestCabin: o.longestCabin ?? null,
      mixed: Boolean(o.mixed),
      status: o.status,
      requestedPassengers: o.requestedPassengers,
      seatsKnown: o.seatsKnown ?? null,
      seatsExact: Boolean(o.seatsExact),
      mileage: o.mileage ?? null,
      cashAmount: o.cashAmount ?? null,
      cashCurrency: o.cashCurrency ?? null,
      fees: o.fees ?? null,
      pricingBasis: o.pricingBasis ?? null,
      isConfirmedPair: Boolean(o.isConfirmedPair)
    }))
  }))

  let bundleScratchpad: BundleScratchpadRecord[] = []
  if (normalized.includeScratchpad) {
    const rows = db.raw
      .prepare('SELECT * FROM scratchpad_items ORDER BY flightDate ASC, departure ASC, pinKey ASC')
      .all() as unknown as ScratchpadItemRow[]

    const engineSet = normalized.engines.length > 0 ? new Set(normalized.engines) : null
    const fromSet =
      normalized.fromCities.length > 0
        ? new Set(expandMultiAirportFilterCodes(normalized.fromCities))
        : null
    const toSet =
      normalized.toCities.length > 0
        ? new Set(expandMultiAirportFilterCodes(normalized.toCities))
        : null

    bundleScratchpad = rows
      .filter((r) => {
        if (engineSet && !engineSet.has(r.engine.toUpperCase())) return false
        if (fromSet && !fromSet.has(r.fromCity.toUpperCase())) return false
        if (toSet && !toSet.has(r.toCity.toUpperCase())) return false
        if (normalized.startDate && r.flightDate < normalized.startDate) return false
        if (normalized.endDate && r.flightDate > normalized.endDate) return false
        return true
      })
      .map((r) => ({
        pinKey: r.pinKey,
        role: r.role,
        engine: r.engine.toUpperCase(),
        cabin: r.cabin,
        flightDate: r.flightDate,
        fromCity: r.fromCity.toUpperCase(),
        toCity: r.toCity.toUpperCase(),
        departure: r.departure,
        arrival: r.arrival,
        duration: r.duration ?? null,
        stops: r.stops,
        totalLagDays: r.totalLagDays,
        flightDesignators: r.flightDesignators,
        carrierLabel: r.carrierLabel,
        aircraftLabel: r.aircraftLabel ?? null,
        physicalFlightKey: r.physicalFlightKey,
        snapshotMileage: r.snapshotMileage ?? null,
        snapshotFees: r.snapshotFees ?? null,
        snapshotCashAmount: r.snapshotCashAmount ?? null,
        snapshotCashCurrency: r.snapshotCashCurrency ?? null,
        snapshotSeatsKnown: r.snapshotSeatsKnown ?? null,
        snapshotSeatsExact: Boolean(r.snapshotSeatsExact),
        snapshotStatus: r.snapshotStatus,
        snapshotMixed: Boolean(r.snapshotMixed),
        snapshotLongestCabin: r.snapshotLongestCabin ?? null,
        pinnedCapturedAt: r.pinnedCapturedAt ?? null
      }))
  }

  return {
    schema: FLIGHTPLAN_BUNDLE_SCHEMA,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    filters: normalized,
    requests: bundleRequests,
    awards: bundleAwards,
    scratchpad: bundleScratchpad
  }
}

export const EXPORT_CSV_HEADERS = [
  'date',
  'engine',
  'from',
  'to',
  'departure',
  'arrival',
  'durationMin',
  'stops',
  'flights',
  'carriers',
  'cabin',
  'status',
  'seats',
  'seatsExact',
  'mileage',
  'cashAmount',
  'cashCurrency',
  'fees',
  'partner',
  'mixedCabin',
  'fareCode',
  'capturedAt'
] as const

function csvEscape(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

/**
 * Long-format CSV export: strictly 1 row per `(flight x cabin offer)`.
 */
export function exportCsv(db: FlightplanDb, options: ExportTransferOptions = {}): {
  csv: string
  awardCount: number
  offerRowCount: number
} {
  const { awards } = queryFilteredAwardsForExport(db, options)
  const lines: string[] = [EXPORT_CSV_HEADERS.join(',')]
  let offerRowCount = 0

  for (const award of awards) {
    const firstSeg = award.segments[0]
    const lastSeg = award.segments[award.segments.length - 1]
    const flightsStr = award.segments.map((s) => s.flight).join(' / ')
    const carriersStr = [...new Set(award.segments.map((s) => s.airline))].join(' / ')

    const offersToEmit: Array<{
      cabin: Cabin
      status: 'open' | 'waitlisted'
      seats: number | null
      seatsExact: boolean
      mileage: number | null
      cashAmount: number | null
      cashCurrency: string | null
      fees: string | null
      mixed: boolean
      fareCode: string
    }> =
      award.offers.length > 0
        ? award.offers.map((o) => ({
            cabin: o.cabin,
            status: o.status,
            seats: o.seatsKnown,
            seatsExact: Boolean(o.seatsExact),
            mileage: o.mileage,
            cashAmount: o.cashAmount,
            cashCurrency: o.cashCurrency,
            fees: o.fees,
            mixed: Boolean(o.mixed),
            fareCode: o.fareCode
          }))
        : [
            {
              cabin: award.cabin,
              status: 'open',
              seats: award.quantity,
              seatsExact: false,
              mileage: award.mileage,
              cashAmount: null,
              cashCurrency: null,
              fees: award.fees,
              mixed: Boolean(award.mixed),
              fareCode: award.fares
            }
          ]

    for (const offer of offersToEmit) {
      offerRowCount += 1
      lines.push(
        [
          award.date,
          award.engine,
          award.fromCity,
          award.toCity,
          firstSeg?.departure ?? '',
          lastSeg?.arrival ?? '',
          award.duration ?? '',
          award.stops,
          flightsStr,
          carriersStr,
          offer.cabin,
          offer.status,
          offer.seats ?? '',
          offer.seatsExact ? 'true' : 'false',
          offer.mileage ?? '',
          offer.cashAmount ?? '',
          offer.cashCurrency ?? '',
          offer.fees ?? '',
          award.partner ? 'true' : 'false',
          offer.mixed ? 'true' : 'false',
          offer.fareCode,
          award.capturedAt ?? ''
        ]
          .map(csvEscape)
          .join(',')
      )
    }
  }

  return {
    csv: `${lines.join('\n')}\n`,
    awardCount: awards.length,
    offerRowCount
  }
}

export function serializeExportTransfer(
  db: FlightplanDb,
  options: ExportTransferOptions = {}
): SerializedExportTransfer {
  const format = options.format ?? DEFAULT_EXPORT_SETTINGS.format
  const gzip = options.gzip ?? DEFAULT_EXPORT_SETTINGS.gzip
  const dateStamp = (options.exportedAt ?? new Date().toISOString()).slice(0, 10)

  if (format === 'csv') {
    const { csv, awardCount, offerRowCount } = exportCsv(db, options)
    const rawBuf = Buffer.from(csv, 'utf8')
    const buffer = gzip ? zlib.gzipSync(rawBuf) : rawBuf
    return {
      format: 'csv',
      gzip,
      contentType: gzip ? 'application/gzip' : 'text/csv; charset=utf-8',
      filename: `flightplan-export-${dateStamp}.csv${gzip ? '.gz' : ''}`,
      buffer,
      stats: {
        requests: 0,
        awards: awardCount,
        offers: offerRowCount,
        scratchpad: 0
      }
    }
  }

  const bundle = exportBundle(db, options)
  const rawBuf = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
  const buffer = gzip ? zlib.gzipSync(rawBuf) : rawBuf
  const offerCount = bundle.awards.reduce((sum, a) => sum + a.offers.length, 0)

  return {
    format: 'json',
    gzip,
    contentType: gzip ? 'application/gzip' : 'application/json; charset=utf-8',
    filename: `flightplan-export-${dateStamp}.json${gzip ? '.gz' : ''}`,
    buffer,
    stats: {
      requests: bundle.requests.length,
      awards: bundle.awards.length,
      offers: offerCount,
      scratchpad: bundle.scratchpad.length
    }
  }
}

/**
 * Transactional, idempotent merge importer for `flightplan-bundle/v1` JSON (or gzipped JSON).
 */
export function importBundle(
  db: FlightplanDb,
  rawInput: unknown
): ImportBundleResult {
  let payload: unknown = rawInput
  if (Buffer.isBuffer(rawInput)) {
    const buf =
      rawInput.length >= 2 && rawInput[0] === 0x1f && rawInput[1] === 0x8b
        ? zlib.gunzipSync(rawInput)
        : rawInput
    payload = JSON.parse(buf.toString('utf8'))
  } else if (typeof rawInput === 'string') {
    payload = JSON.parse(rawInput)
  }

  const parsed = flightplanBundleV1Schema.safeParse(payload)
  if (!parsed.success) {
    throw new Error(
      `Invalid Flightplan bundle (${FLIGHTPLAN_BUNDLE_SCHEMA}): ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
        .join('; ')}`
    )
  }

  const bundle = parsed.data

  return db.transaction(() => {
    let importedRequests = 0
    let skippedRequests = 0
    let awardsSaved = 0
    let offersSaved = 0
    let scratchpadUpserted = 0

    const reqIdByRefKey = new Map<string, number>()
    const skippedRefKeys = new Set<string>()

    for (const req of bundle.requests) {
      const scope = {
        engine: req.engine.toUpperCase(),
        accountScope: req.accountScope || 'imported',
        partners: req.partners,
        fromCity: req.fromCity.toUpperCase(),
        toCity: req.toCity.toUpperCase(),
        departDate: req.departDate,
        returnDate: req.returnDate ?? null,
        cabin: req.cabin ?? null,
        quantity: req.quantity
      }
      const existing = db.findDuplicateRequestByHash(scope, req.contentHash)
      if (existing) {
        skippedRequests += 1
        skippedRefKeys.add(req.refKey)
        reqIdByRefKey.set(req.refKey, existing.id)
        continue
      }

      const id = db.insertRequest({
        engine: scope.engine,
        accountScope: scope.accountScope,
        partners: scope.partners,
        fromCity: scope.fromCity,
        toCity: scope.toCity,
        departDate: scope.departDate,
        returnDate: scope.returnDate,
        cabin: scope.cabin,
        quantity: scope.quantity,
        assets: '{}',
        source: 'import',
        status: req.status,
        capturedAt: req.capturedAt,
        parsedAt: req.parsedAt ?? new Date().toISOString(),
        parserVersion: req.parserVersion ?? null,
        contentHash: req.contentHash,
        offerCount: req.offerCount
      })
      importedRequests += 1
      reqIdByRefKey.set(req.refKey, id)
    }

    for (const award of bundle.awards) {
      if (award.requestRefKey && skippedRefKeys.has(award.requestRefKey)) {
        continue
      }
      const mappedReqId = award.requestRefKey
        ? (reqIdByRefKey.get(award.requestRefKey) ?? null)
        : null

      db.insertAwardWithSegments(
        {
          requestId: mappedReqId,
          engine: award.engine.toUpperCase(),
          partner: award.partner,
          fromCity: award.fromCity.toUpperCase(),
          toCity: award.toCity.toUpperCase(),
          date: award.date,
          cabin: award.cabin,
          longestCabin: award.longestCabin ?? null,
          mixed: award.mixed,
          duration: award.duration ?? null,
          stops: award.stops,
          quantity: award.quantity,
          mileage: award.mileage ?? null,
          fees: award.fees ?? null,
          fares: award.fares,
          itineraryKey: award.itineraryKey ?? null,
          legDirection: award.legDirection,
          capturedAt: award.capturedAt ?? null
        },
        award.segments.map((s) => ({
          position: s.position,
          airline: s.airline.toUpperCase(),
          flight: s.flight.toUpperCase(),
          aircraft: s.aircraft ?? null,
          fromCity: s.fromCity.toUpperCase(),
          toCity: s.toCity.toUpperCase(),
          date: s.date,
          departure: s.departure,
          arrival: s.arrival,
          duration: s.duration ?? null,
          nextConnection: s.nextConnection ?? null,
          cabin: s.cabin ?? null,
          stops: s.stops,
          lagDays: s.lagDays,
          bookingCode: s.bookingCode ?? null
        })),
        award.offers.map((o) => ({
          requestId: mappedReqId,
          engine: award.engine.toUpperCase(),
          legDirection: o.legDirection,
          fareCode: o.fareCode,
          fareName: o.fareName,
          saver: o.saver,
          cabin: o.cabin,
          segmentCabins: o.segmentCabins,
          longestCabin: o.longestCabin ?? null,
          mixed: o.mixed,
          status: o.status,
          requestedPassengers: o.requestedPassengers,
          seatsKnown: o.seatsKnown ?? null,
          seatsExact: o.seatsExact,
          mileage: o.mileage ?? null,
          cashAmount: o.cashAmount ?? null,
          cashCurrency: o.cashCurrency ?? null,
          fees: o.fees ?? null,
          pricingBasis: o.pricingBasis ?? null,
          isConfirmedPair: o.isConfirmedPair
        }))
      )
      awardsSaved += 1
      offersSaved += award.offers.length
    }

    for (const pin of bundle.scratchpad) {
      db.upsertScratchpadItem({
        pinKey: pin.pinKey,
        role: pin.role,
        engine: pin.engine.toUpperCase(),
        cabin: pin.cabin,
        flightDate: pin.flightDate,
        fromCity: pin.fromCity.toUpperCase(),
        toCity: pin.toCity.toUpperCase(),
        departure: pin.departure,
        arrival: pin.arrival,
        duration: pin.duration ?? null,
        stops: pin.stops,
        totalLagDays: pin.totalLagDays,
        flightDesignators: pin.flightDesignators,
        carrierLabel: pin.carrierLabel,
        aircraftLabel: pin.aircraftLabel ?? null,
        physicalFlightKey: pin.physicalFlightKey,
        snapshotMileage: pin.snapshotMileage ?? null,
        snapshotFees: pin.snapshotFees ?? null,
        snapshotCashAmount: pin.snapshotCashAmount ?? null,
        snapshotCashCurrency: pin.snapshotCashCurrency ?? null,
        snapshotSeatsKnown: pin.snapshotSeatsKnown ?? null,
        snapshotSeatsExact: pin.snapshotSeatsExact,
        snapshotStatus: pin.snapshotStatus,
        snapshotMixed: pin.snapshotMixed,
        snapshotLongestCabin: pin.snapshotLongestCabin ?? null,
        pinnedCapturedAt: pin.pinnedCapturedAt ?? null
      })
      scratchpadUpserted += 1
    }

    return {
      schema: FLIGHTPLAN_BUNDLE_SCHEMA,
      importedRequests,
      skippedRequests,
      awardsSaved,
      offersSaved,
      scratchpadUpserted
    }
  })
}
